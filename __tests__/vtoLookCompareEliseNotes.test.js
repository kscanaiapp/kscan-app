'use strict';

// Build 42 -- Studio Compare -> Elise (journeys 5 and 7). Pressing "Style with
// Elise" on one of two compared looks seeds Elise with what differs and what
// stays the same, read from the REAL Studio reducer at press time. A look that
// is no longer live (removed, or the session moved on after render) seeds
// nothing. MOCK PROVIDER ONLY: no generation is made or certified here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRenderer, createReactNativeStub, runModule, findAll } = require('./helpers/componentRenderer');

const j = { jsx: false };
const types = runModule('types/vto.ts', {}, j);
const eligibility = runModule('services/vto/vtoEligibility.ts', { '../../types/vto': types }, j);
const selection = runModule('services/vto/vtoOutfitSelection.ts', { '../../types/vto': types, './vtoEligibility': eligibility }, j);
const studio = runModule('services/vto/vtoStudioSession.ts', { '../../types/vto': types, './vtoOutfitSelection': selection }, j);

const T0 = 1_000_000;
const MOCK = (requestId) => ({ requestId, provider: 'mock', dataUri: `data:image/png;base64,${requestId}`, mediaType: 'image/png', width: 1, height: 1, isAiVisualization: true, latencyMs: 1 });
const SHIRT = { productRef: 'prod_shirt', imageUrl: 'https://cdn.example.com/shirt.jpg', category: 'oxford shirt', brand: 'Atelier', commerceSource: 'x', productUrl: 'https://shop.example.com/shirt' };
const TROUSER = { productRef: 'prod_trouser', imageUrl: 'https://cdn.example.com/trouser.jpg', category: 'wool trousers', brand: 'Maison', commerceSource: 'x', productUrl: 'https://shop.example.com/trouser' };
const JEANS = { productRef: 'prod_jeans', imageUrl: 'https://cdn.example.com/jeans.jpg', category: 'denim jeans', brand: 'Denim', commerceSource: 'x', productUrl: 'https://shop.example.com/jeans' };

function session({ compare = true } = {}) {
  let s = studio.createVtoStudioSession('actor-a', T0);
  s = studio.startVtoStudioSelection(s, { top: SHIRT, bottom: TROUSER, fullBody: null }, T0);
  let b = studio.beginVtoStudioGeneration(s, T0);
  s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, MOCK('r1'), T0).session;
  s = studio.setVtoStudioActiveSelection(s, { top: SHIRT, bottom: JEANS, fullBody: null }, T0);
  b = studio.beginVtoStudioGeneration(s, T0 + 1);
  s = studio.recordVtoStudioLook(b.session, 'actor-a', b.pending, MOCK('r2'), T0 + 1).session;
  if (compare) {
    s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[0].id }, T0);
    s = studio.toggleVtoStudioCompare(s, { kind: 'look', lookId: s.looks[1].id }, T0);
  }
  return s;
}

function mount(rendered, live = () => rendered) {
  const r = createRenderer();
  r.react.useSyncExternalStore = () => rendered;
  const styled = [];
  const mod = runModule('components/vto/VtoLookCompare.tsx', {
    ...r.runtimeModules,
    'react-native': createReactNativeStub(),
    '../../constants/theme': { LUXURY: new Proxy({}, { get: () => '#000' }), RADIUS: { md: 8, lg: 12 }, SPACING: new Proxy({}, { get: () => 8 }) },
    '../luxury': { SecondaryButton: 'SecondaryButton' },
    '../../services/openExternalUrl': { openExternalUrl: () => Promise.resolve(true) },
    '../../services/vto/vtoStudioSession': studio,
    '../../services/vto/vtoStudioSessionStore': {
      getVtoStudioSession: live, subscribeVtoStudioSession: () => () => {}, studioToggleCompare: () => {}, studioRemoveLook: () => {},
    },
    '../../services/vto/vtoOutfitSelection': selection,
  });
  const tree = r.render({ type: mod.VtoLookCompare, props: { onStyleLook: (look, notes) => styled.push({ look, notes }) }, key: null });
  const press = (look) => findAll(tree, (n) => n.props && n.props.testID === `vto-look-${look.id}-style`)[0].props.onPress();
  return { press, styled };
}

test('J5/J7: styling one of two compared looks names the differing slot and the kept slot, nothing more', () => {
  const s = session();
  const { press, styled } = mount(s);
  press(s.looks[1]);
  assert.equal(styled.length, 1);
  assert.equal(styled[0].look, s.looks[1]);
  assert.equal(styled[0].notes,
    'Compare with my other selected look. Different selections: bottom. Keep the same top selection. Visual preservation is unverified.');
  assert.doesNotMatch(styled[0].notes, /https?:|data:image|prod_|r1|r2/, 'no URL, image, product ref or request id reaches Elise');
});

test('J5: a look styled outside a two-look comparison seeds no comparison notes', () => {
  const s = session({ compare: false });
  const { press, styled } = mount(s);
  press(s.looks[0]);
  assert.equal(styled.length, 1);
  assert.equal(styled[0].notes, '');
});

test('J9: a look removed (or a session replaced) after render seeds nothing', () => {
  const s = session();
  const removed = studio.removeVtoStudioLook ? studio.removeVtoStudioLook(s, s.looks[1].id, T0 + 2) : { ...s, looks: [s.looks[0]] };
  const gone = mount(s, () => removed);
  gone.press(s.looks[1]);
  assert.equal(gone.styled.length, 0, 'removed look');
  const other = mount(s, () => session());
  other.press(s.looks[0]);
  assert.equal(other.styled.length, 0, 'a different session object');
});
