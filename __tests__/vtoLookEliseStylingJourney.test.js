'use strict';

// VTO Evolution 2.1 -- Generated look -> Elise ("Style with Elise").
//
// The REAL Studio looks section, the REAL metadata-only draft builder and the
// REAL composer seed run; navigation and the compare grid are synthetic. The
// two Elise screens are too heavy to mount here, so how they consume the seed
// is pinned structurally (draft precedence, composer only, never a send, never
// a route parameter). Mock-only: no model call is made or certified here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRenderer, runModule, findAll } = require('./helpers/componentRenderer');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const seedMod = () => runModule('services/style-chat/eliseComposerSeed.ts', {}, { jsx: false });

test('seed: one-shot, actor-bound, bounded, printable, expiring', () => {
  const s = seedMod();
  assert.equal(s.seedEliseComposer({ actorKey: null, text: 'x', source: 'vto_look' }), false, 'no actor, no seed');
  assert.equal(s.seedEliseComposer({ actorKey: 'a#1', text: '   ', source: 'vto_look' }), false, 'empty text is not a seed');

  assert.equal(s.seedEliseComposer({ actorKey: 'a#1', text: 'Hello\u0000\u001b[31m  there\n', source: 'vto_look' }, 0), true);
  assert.equal(s.hasEliseComposerSeed('b#2', 1), false, 'another actor never sees it');
  assert.equal(s.hasEliseComposerSeed('a#1', 1), true);
  assert.equal(s.takeEliseComposerSeed('a#1', 2), 'Hello [31m there');
  assert.equal(s.takeEliseComposerSeed('a#1', 3), null, 'consumed once');

  s.seedEliseComposer({ actorKey: 'a#1', text: 'y'.repeat(5000), source: 'vto_look' }, 0);
  assert.equal(s.takeEliseComposerSeed('a#1', 1).length, s.ELISE_COMPOSER_SEED_MAX_CHARS);

  s.seedEliseComposer({ actorKey: 'a#1', text: 'late', source: 'vto_look' }, 0);
  assert.equal(s.takeEliseComposerSeed('a#1', s.ELISE_COMPOSER_SEED_TTL_MS + 1), null, 'expired');

  s.seedEliseComposer({ actorKey: 'a#1', text: 'mine', source: 'vto_look' }, 0);
  assert.equal(s.takeEliseComposerSeed('a#2', 1), null, 'a new epoch of the same user is a different actor');
  assert.equal(s.takeEliseComposerSeed('a#1', 2), null, 'and the attempt dropped it');
});

const LOOK = {
  id: 'look_s1_1',
  dataUri: 'data:image/png;base64,SECRETPIXELS',
  requestKey: 'actor#s1#1',
  createdAtMs: 1,
  garments: [
    { slot: 'top', kind: 'commerce', brand: '<b>Atelier</b>', productRef: 'p1', productUrl: 'https://shop.example.com/p1' },
    { slot: 'bottom', kind: 'closet', brand: 'Private Label', productRef: 'closet_item:aaaaaaaa-bbbb-4ccc-8ddd-000000000001', productUrl: null },
  ],
};

function mountLooks({ resultAwareStyling, mounted = true, actor = 'user:1#3' }) {
  const r = createRenderer();
  const pushed = [];
  const seed = seedMod();
  // Pin the mounted flag to what this case needs, whatever the source says today.
  const current = /\n  style_item: true,/.test(read('services/vto/vtoResultStyling.ts'));
  const rs = runModule('services/vto/vtoResultStyling.ts', {}, current === mounted ? { jsx: false } : {
    jsx: false,
    mutate: mounted ? (src) => src.replace('\n  style_item: false,', '\n  style_item: true,') : (src) => src.replace('\n  style_item: true,', '\n  style_item: false,'),
  });
  const selection = { isVtoOutfitAvailable: (g) => g.buildEnabled && g.remoteEnabled };
  const mod = runModule('components/vto/VtoStudioLooks.tsx', {
    ...r.runtimeModules,
    'react-native': { View: 'View', StyleSheet: { create: (x) => x } },
    'expo-router': { router: { push: (to) => pushed.push(to) } },
    '../../constants/theme': { SPACING: { lg: 16 } },
    '../../hooks/useVtoOutfitGates': {
      useVtoOutfitControls: () => ({
        gates: { buildEnabled: true, remoteEnabled: true },
        experiences: { outfitTransfer: false, garmentReplacement: false, wardrobeGap: false, resultAwareStyling },
      }),
    },
    '../../services/actorScope': { currentActorScopeKey: () => actor },
    '../../services/style-chat/eliseComposerSeed': seed,
    '../../services/vto/vtoOutfitSelection': selection,
    '../../services/vto/vtoResultStyling': rs,
    './VtoLookCompare': { VtoLookCompare: 'VtoLookCompare' },
    './VtoSaveToDressingRoom': { VtoSaveToDressingRoom: 'VtoSaveToDressingRoom' },
  });
  const tree = r.render({ type: mod.VtoStudioLooks, props: {}, key: null });
  const compare = findAll(tree, (n) => n.type === 'VtoLookCompare')[0];
  return { compare, pushed, seed };
}

test('Studio look -> "Style with Elise": metadata-only, editable draft seeded for this actor, Elise opened, nothing sent', () => {
  const { compare, pushed, seed } = mountLooks({ resultAwareStyling: true });
  assert.equal(typeof compare.props.onStyleLook, 'function');
  compare.props.onStyleLook(LOOK);
  assert.deepEqual(pushed, ['/style-chat'], 'the existing Elise route, with no parameters');
  const text = seed.takeEliseComposerSeed('user:1#3');
  assert.match(text, /^How would you style this try-on look: a top I'm considering \(Atelier\) and a bottom from my Closet\?/);
  assert.match(text, /AI visualization, so please don't judge fit or size/);
  // No image, link, Closet id, request id or Closet brand travels.
  assert.doesNotMatch(text, /data:|base64|SECRETPIXELS|https?:|closet_item|aaaaaaaa|actor#|look_s1|Private Label|<b>/);
});

test('the action is absent unless the switch is on AND the journey is mounted', () => {
  assert.equal(mountLooks({ resultAwareStyling: false }).compare.props.onStyleLook, undefined);
  assert.equal(mountLooks({ resultAwareStyling: true, mounted: false }).compare.props.onStyleLook, undefined);
});

test('Elise chat: the seed fills an EMPTY composer only, once, for this actor -- never a send, never a route parameter', () => {
  const src = read('app/style-chat/[sessionId].tsx');
  const at = src.indexOf('takeEliseComposerSeed(currentActorScopeKey())');
  assert.ok(at > 0, 'consumed with the live actor key');
  const block = src.slice(src.lastIndexOf('useEffect(() => {', at), src.indexOf('}, [stableSessionId]);', at));
  const draftCheck = block.indexOf('if (getDraftComposerText(stableSessionId, actorKey)) return;');
  assert.ok(draftCheck > 0 && draftCheck < block.indexOf('takeEliseComposerSeed'), 'an existing draft wins and the seed is not taken');
  assert.match(block, /if \(seed\) setComposerText\(seed\);/);
  assert.doesNotMatch(block, /send|submit|handleSend|sendMessage/i, 'placing text never sends it');
  // The only route parameters the chat screen reads are the session id and where Back goes.
  assert.match(src, /const \{ sessionId, returnToOrigin \} = useLocalSearchParams<\{ sessionId: string; returnToOrigin\?: string \}>\(\)/);
  assert.equal((src.match(/useLocalSearchParams/g) || []).length, 2, 'import + the one read');
});

test('Elise list: a waiting seed opens a fresh conversation exactly like a Scanner handoff does', () => {
  const src = read('app/style-chat/index.tsx');
  assert.match(src, /if \(!handoff && !hasEliseComposerSeed\(currentActorScopeKey\(\)\)\) return;\s*void handleNewSession\(\{ returnToOrigin: true \}\);/);
});

test('the seed is not the server-bound handoff context and has no deep-link surface', () => {
  const seed = read('services/style-chat/eliseComposerSeed.ts');
  assert.doesNotMatch(seed.replace(/\/\/.*$/gm, ''), /import |styleChatHandoffContext|Linking|expo-router|useLocalSearchParams/);
  for (const rel of ['app/+native-intent.ts', 'app/_layout.tsx']) {
    assert.doesNotMatch(read(rel), /eliseComposerSeed|seedEliseComposer/, `${rel} must not reach the seed`);
  }
});

test('Studio -> Dressing Room: each look gets the SAME explicit save the try-on sheet uses; no Closet id leaves', () => {
  const { compare } = mountLooks({ resultAwareStyling: false });
  assert.equal(typeof compare.props.renderSave, 'function', 'save is offered whenever the looks section is');
  const el = compare.props.renderSave(LOOK);
  assert.equal(el.type, 'VtoSaveToDressingRoom');
  assert.equal(el.props.dataUri, LOOK.dataUri, 'the in-memory result, exported only on tap by the save component');
  assert.equal(el.props.origin, 'commerce_product');
  assert.equal(el.props.productRef, 'p1');
  const closetFirst = { ...LOOK, garments: [{ ...LOOK.garments[1], slot: 'top' }] };
  const owned = compare.props.renderSave(closetFirst);
  assert.equal(owned.props.origin, 'closet_item');
  assert.equal(owned.props.productRef, null, 'a Closet id is never written into the Dressing Room item');
  assert.equal(owned.props.brand, null);
});

test('VtoLookCompare keeps zero persistence imports; the save lives only in the quarantined component', () => {
  const src = read('components/vto/VtoLookCompare.tsx');
  assert.doesNotMatch(src, /VtoSaveToDressingRoom|AddScanToDressingRoomModal|vtoResultExport|AsyncStorage|supabase/);
});
