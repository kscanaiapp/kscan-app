'use strict';

/**
 * B42-REF-03 CX-03: a garment just scanned can be kept in the Closet from its own
 * result, through the SAME promotion Recent Scans uses, and keeps its own name.
 *
 * The stores, the promotion and the actor context are the real modules over an
 * in-memory file system; only native media, cloud and sync are stand-ins.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  byTestId,
  createReactNativeStub,
  createRenderer,
  readSource,
  runModule,
  settle,
  textContent,
} = require('./helpers/componentRenderer');

function world(platformOS = 'ios') {
  const files = new Map();
  const fileSystem = {
    documentDirectory: '/doc/',
    EncodingType: { UTF8: 'utf8' },
    async makeDirectoryAsync() {},
    async getInfoAsync(p) { return { exists: files.has(p) }; },
    async readAsStringAsync(p) { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p); },
    async writeAsStringAsync(p, c) { files.set(p, c); },
    async moveAsync({ from, to }) { files.set(to, files.get(from) ?? `bytes(${from})`); files.delete(from); },
    async copyAsync({ from, to }) { files.set(to, files.get(from) ?? `bytes(${from})`); },
    async deleteAsync(p) { files.delete(p); },
  };
  let seq = 0;
  const imageManipulator = {
    SaveFormat: { JPEG: 'jpeg' },
    manipulateAsync: async (uri) => {
      seq += 1;
      files.set(`/cache/${seq}.jpg`, `derived-from:${uri}`);
      return { uri: `/cache/${seq}.jpg` };
    },
  };
  const actorContext = runModule('services/actorContext.js', {});
  const library = runModule('services/library.js', {
    'expo-file-system/legacy': fileSystem,
    'expo-image-manipulator': imageManipulator,
    './savedScansCloud': { saveScanToCloud: async () => ({ ok: true }), softDeleteCloudSavedScan: async () => ({ ok: true }) },
    './identificationSnapshot': {
      hydrateScanHistory: (raw, hydrateOne) => ({ records: (raw || []).map(hydrateOne).filter(Boolean), corruptedCount: 0 }),
    },
    './purchaseOptions': { isPurchaseOptionsSnapshot: Array.isArray, normalizePurchaseOptions: (v) => v ?? [] },
    './dressingRoomCommerce': { isPurchaseOptionsSnapshot: Array.isArray, normalizePurchaseOptions: (v) => v ?? [] },
    './multiItemCommerce': {},
    './actorContext': actorContext,
  });
  const closetLibrary = runModule('services/closetLibrary.js', {
    'expo-file-system/legacy': fileSystem,
    'expo-image-manipulator': imageManipulator,
    'react-native': { Platform: { OS: platformOS } },
    './actorContext': actorContext,
    './library': library,
  });
  const closetPromotion = runModule('services/closetPromotion.js', { './closetLibrary': closetLibrary });
  const synced = [];
  const scannerClosetSave = runModule('services/scannerClosetSave.js', {
    './library': library,
    './closetPromotion': closetPromotion,
    './actorContext': actorContext,
    './closet/closetSyncCoordinator': { noteClosetItemSaved: async (owner, id) => { synced.push([owner, id]); } },
  });
  actorContext.advanceActorEpoch('A');
  return { actorContext, library, closetLibrary, closetPromotion, scannerClosetSave, synced };
}

const SKIRT = {
  result: 'A denim skirt',
  metadata: { category: 'dress', itemType: 'denim skirt', color: 'blue' },
  identificationSnapshot: { contractVersion: 'v1', category: 'dress', subtype: 'denim skirt', source: {} },
  products: [],
};

const saveScan = (w, analysis = SKIRT) => w.library.saveScan({
  photoUri: '/tmp/capture.jpg', analysis, source: 'camera', actorRequest: w.actorContext.createActorRequest(),
});

test('a scanned garment is kept once, with its own name, however many times it is added', async () => {
  const w = world();
  const scan = await saveScan(w);
  const add = () => w.scannerClosetSave.addScanToCloset({ scanId: scan.id });
  const results = [await add(), await add(), ...(await Promise.all([add(), add()]))];
  assert.deepEqual(results.map((r) => r.ok), [true, true, true, true]);
  const items = await w.closetLibrary.loadCloset('A');
  assert.equal(items.length, 1);
  assert.equal(items[0].subtype, 'denim skirt', 'the outfit builder reads this: without it a skirt is a dress');
  assert.equal(items[0].title, 'denim skirt');
  assert.equal(items[0].category, 'dress');
  assert.deepEqual(w.synced[0], ['A', items[0].id]);
  assert.equal(await w.scannerClosetSave.isScanInCloset(scan.id), true);
  assert.equal((await w.library.loadLibrary('A')).length, 1, 'the scan stays in Recent Scans');
});

test('the validated V2 identification names the garment first; a scan with neither keeps its category', () => {
  const { closetPromotion } = world();
  const draft = (extra) => closetPromotion.mapScanToClosetDraft({ id: 'scan_1', attributes: { category: 'dress' }, ...extra });
  assert.equal(draft({
    identificationSnapshotV2: { identification: { item: { subtype: 'midi skirt' } } },
    identificationSnapshot: { subtype: 'skirt' },
  }).subtype, 'midi skirt');
  const plain = draft({});
  assert.equal(plain.subtype, null);
  assert.equal(plain.title, 'dress');
});

test("another account's scan is never added, and an account switch mid-save adds nothing", async () => {
  const w = world();
  const scan = await saveScan(w);
  w.actorContext.advanceActorEpoch('B');
  assert.equal(await w.scannerClosetSave.isScanInCloset(scan.id), false);
  assert.equal((await w.scannerClosetSave.addScanToCloset({ scanId: scan.id })).ok, false);

  w.actorContext.advanceActorEpoch('A');
  const switched = await w.scannerClosetSave.addScanToCloset({
    scanId: null,
    saveScanFirst: async () => { w.actorContext.advanceActorEpoch('B'); return scan.id; },
  });
  assert.equal(switched.ok, false);
  assert.deepEqual([await w.closetLibrary.loadCloset('A'), await w.closetLibrary.loadCloset('B')], [[], []]);
  assert.deepEqual(w.synced, []);
});

test('an unsaved garment is saved first; if that fails nothing is added', async () => {
  const w = world();
  const scan = await saveScan(w);
  assert.equal((await w.scannerClosetSave.addScanToCloset({ scanId: null, saveScanFirst: async () => null })).ok, false);
  assert.equal((await w.scannerClosetSave.addScanToCloset({ scanId: null, saveScanFirst: async () => scan.id })).ok, true);
  assert.equal((await w.closetLibrary.loadCloset('A')).length, 1);
});

// ── The control ─────────────────────────────────────────────────────────────

function mountButton({ inCloset = false } = {}) {
  const renderer = createRenderer();
  const state = { alerts: [], adds: 0, inCloset, respond: null };
  const { AddScanToClosetButton } = runModule('components/scan-results/AddScanToClosetButton.tsx', {
    ...renderer.runtimeModules,
    'react-native': { ...createReactNativeStub(), Alert: { alert: (...args) => state.alerts.push(args) } },
    '../../constants/theme': { LUXURY: { typography: {}, colors: {} }, SPACING: {}, RADIUS: {} },
    '../../services/scannerClosetSave': {
      isScanInCloset: async () => state.inCloset,
      addScanToCloset: () => { state.adds += 1; return new Promise((resolve) => { state.respond = resolve; }); },
    },
  });
  const render = () => renderer.render(renderer.jsx(AddScanToClosetButton, { scanId: 'scan_1' }, 'scan_1'));
  return { render, state };
}

test('Add to Closet shows progress, ignores a double tap and confirms', async () => {
  const { render, state } = mountButton();
  render();
  await settle();
  const [button] = byTestId(render(), 'add-to-closet');
  assert.equal(textContent(button), 'Add to Closet');
  assert.equal(button.props.accessibilityRole, 'button');
  button.props.onPress();
  button.props.onPress();
  assert.equal(state.adds, 1);
  const [busy] = byTestId(render(), 'add-to-closet');
  assert.equal(textContent(busy), 'Adding…');
  assert.equal(busy.props.disabled, true);
  state.respond({ ok: true });
  await settle();
  assert.equal(textContent(byTestId(render(), 'add-to-closet-saved')[0]), 'In Your Closet');
});

test('a garment already in the Closet says so instead of offering a second copy', async () => {
  const { render } = mountButton({ inCloset: true });
  render();
  await settle();
  assert.equal(byTestId(render(), 'add-to-closet').length, 0);
  assert.equal(byTestId(render(), 'add-to-closet-saved').length, 1);
});

test('a failure explains itself and can be tried again', async () => {
  const { render, state } = mountButton();
  render();
  await settle();
  byTestId(render(), 'add-to-closet')[0].props.onPress();
  state.respond({ ok: false, reason: 'android_requires_authenticated_actor' });
  await settle();
  assert.deepEqual(state.alerts, [['Could not add to Closet', 'Sign in to save items to your Closet.']]);
  assert.equal(byTestId(render(), 'add-to-closet')[0].props.disabled, false);
});

test('the result offers it for an identified garment only, under the existing Closet setting', () => {
  const app = readSource('app.js');
  assert.match(app, /closetAction=\{CLOSET_SEPARATION_V1 && \(batchResultVisible \|\| savedScanId\) \?/);
  assert.match(app, /key=\{batchResultVisible \? activeBatchItem\.id : savedScanId\}/);
  assert.match(readSource('components/scan-results/ScanResultV2.tsx'), /isConfirmationStep \? null : closetAction/);
});
