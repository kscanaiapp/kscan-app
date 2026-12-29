// Build 42 ACT-01 AM06: repairs for B42-VAL-01 cases EL-03, EL-11 and EL-12.
// The real modules run; app.js decisions are executed from their own source text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js');
let now = 1000;

function load(file, globals = {}) {
  const exports = {};
  const js = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', ...Object.keys(globals), js)(exports, ...Object.values(globals));
  return exports;
}

const handoff = load('services/style-chat/styleChatHandoffContext.ts', { Date: { now: () => now } });
const details = load('services/style-chat/scanGarmentDetails.ts');
const { buildScannerV2Display } = load('services/scannerV2Display.ts');

test('EL-03 an unclaimed handoff of any kind expires and cannot revive', () => {
  for (const source of ['camera', 'upload', 'text-scan']) {
    now = 1000;
    handoff.setStyleChatHandoffContext({ source, category: 'coat' });
    now += 119_999;
    assert.equal(handoff.getStyleChatHandoffContext().category, 'coat');
    now += 1;
    assert.equal(handoff.getStyleChatHandoffContext(), null);
    now = 1000;
    assert.equal(handoff.getStyleChatHandoffContext(), null);
  }
});

test('EL-03 returning to Home drops every unclaimed scan launch', () => {
  const home = read('components/home/HomeLuxuryTechV1.tsx');
  const start = home.indexOf('useFocusEffect(\n');
  const from = home.indexOf('useCallback(', start) + 'useCallback('.length;
  const callback = home.slice(from, home.indexOf('}, [])', from) + 1);
  const focus = new Function(
    'screenActiveRef', 'textScanNavigationInFlightRef', 'setTextScanNavigating', 'sessionLaunchGuardRef',
    'setIsCreatingSession', 'clearStyleChatHandoffContext', `return (${callback})`,
  )({}, {}, () => {}, {}, () => {}, handoff.clearStyleChatHandoffContext);

  handoff.setStyleChatHandoffContext({ source: 'camera', category: 'coat' });
  focus();
  assert.equal(handoff.getStyleChatHandoffContext(), null);
  handoff.prepareScanConversation({ actor: 'a', text: 'coat', context: { source: 'upload' } });
  assert.ok(handoff.scanConversationTicket('a'));
  focus();
  assert.equal(handoff.scanConversationTicket('a'), null);
});

test('EL-11 brand and pattern are named, hedged by confidence, and never invented', () => {
  assert.deepEqual(details.scanGarmentDetails({ brand: ' Acme ', brandConfidence: 'high', pattern: 'striped' }),
    ['Brand: Acme', 'Pattern: striped']);
  assert.deepEqual(details.scanGarmentDetails({ brand: 'Acme', brandConfidence: 'low' }), ['Possible brand: Acme']);
  for (const empty of [null, undefined, {}, { brand: null, pattern: 'Unknown' }, { brand: ' ', pattern: 3 }]) {
    assert.deepEqual(details.scanGarmentDetails(empty), []);
  }
});

function askElise(metadata) {
  const start = app.indexOf('const meta = displayAnalysis?.metadata');
  const body = app.slice(start, app.indexOf("router.push('/style-chat')", start));
  let sent;
  new Function('displayAnalysis', 'source', 'activeResultImageUri', 'setStyleChatHandoffContext', 'scanGarmentDetails', body)(
    { metadata }, 'upload', 'file://local', (context) => { sent = context; }, details.scanGarmentDetails);
  return sent;
}

test('EL-11 Ask Elise carries brand, pattern and secondary colors', () => {
  // Secondary colors come from the Scanner's own projection, not from this test.
  const color = buildScannerV2Display({
    item: { category: 'top', colors: { primary: 'navy', secondary: ['cream', 'rust'] } },
  }).colorLabel;
  assert.equal(color, 'navy, cream, rust');
  const sent = askElise({ color, brand: 'Acme', brandConfidence: 'high', pattern: 'striped', styleTags: ['casual'] });
  assert.equal(sent.color, 'navy, cream, rust');
  assert.deepEqual(sent.descriptors, ['Brand: Acme', 'Pattern: striped', 'casual']);
  assert.equal('owned' in sent, false);
  assert.deepEqual(askElise({}).descriptors, []);
});

test('EL-11 a scan opened from Elise returns with its pattern', () => {
  const start = app.indexOf('appendVisualContextEntry(actorKey, returnToSessionId');
  const call = app.slice(start, app.indexOf('}));', start) + 4);
  let entry;
  new Function('appendVisualContextEntry', 'buildEliseVisualContext', 'actorKey', 'returnToSessionId', 'source',
    'analysis', 'meta', 'scannerIdentificationV2', 'scanPatternDetail', call)(
    (_actor, _session, value) => { entry = value; }, (value) => value, 'user:1', 's', 'scan', {},
    { color: 'navy, cream', brand: 'Acme', pattern: 'striped', styleTags: ['casual'] }, null, details.scanPatternDetail);
  assert.deepEqual(entry.colors, ['navy', 'cream']);
  assert.equal(entry.brand, 'Acme');
  assert.deepEqual(entry.styleAttributes, ['Pattern: striped', 'casual']);
});

test('EL-12 a scan opened from Elise waits for the garment choice', () => {
  const gate = app.slice(app.indexOf('const isReturningToElise ='), app.indexOf('const eligibleBatchSession'));
  const returning = new Function('analysis', 'returnToSessionId', `${gate};return isReturningToElise`);
  const several = { confirmationCandidates: [{ id: 1 }, { id: 2 }] };
  assert.equal(returning(several, 's'), false, 'the picker stays');
  assert.equal(returning({ ...several, selectedItemResult: true }, 's'), true, 'the chosen garment returns');
  assert.equal(returning({ confirmationCandidates: [{ id: 1 }] }, 's'), true);
  assert.equal(returning({}, 's'), true);
  assert.equal(returning(null, 's'), true);
  assert.equal(returning(several, null), false);
  // The return effect and the result surface both follow that one decision.
  assert.match(app, /if \(status !== 'result' \|\| !isReturningToElise \|\| !returnToSessionId/);
  assert.match(app, /const resultSurfaceVisible = status === 'result' && !perceiving && !isReturningToElise;/);
});
