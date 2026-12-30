'use strict';

/**
 * VAL-02 / VAL-11: a finished try-on can be reported from the result itself, and its
 * AI label is always on screen.
 *
 * The real sheet, report control, report provider and reporting services run here over
 * a stub Supabase client. The insert is checked against the live table contract
 * (supabase/migrations/20260815233457_content_reports_ai_output.sql).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  byTestId, byType, createReactNativeStub, createRenderer, deepStub, findAll, readSource, runModule, settle, textContent,
} = require('./helpers/componentRenderer');

const ACTOR = '11111111-1111-4111-8111-111111111111';
const LABEL = /AI VISUALIZATION — NOT A PHOTO/;

function world({ status = 'success', requestId = 'vtoreq_1_abc', signedIn = true, insertError = null, failure = null } = {}) {
  const renderer = createRenderer();
  const inserts = [];
  const calls = { generate: 0, network: 0 };
  let session = signedIn ? { user: { id: ACTOR } } : null;
  const actorContext = runModule('services/actorContext.js', {}, { jsx: false });
  const actorScope = runModule('services/actorScope.ts', { './actorContext': actorContext }, { jsx: false });
  actorContext.advanceActorEpoch(signedIn ? ACTOR : null);

  const supabase = {
    auth: { getSession: async () => ({ data: { session } }) },
    from: (table) => ({ insert: async (row) => { inserts.push({ table, row }); return { error: insertError }; } }),
    functions: { invoke: async () => { calls.network += 1; return { data: null, error: null }; } },
  };
  const contentReports = runModule('services/contentReports.ts', {
    './supabaseClient': { __esModule: true, supabase },
    '../constants/reportReasons': runModule('constants/reportReasons.ts', {}, { jsx: false }),
    './ugcSafetyStore': { isValidUuid: () => true },
  }, { jsx: false });
  const reportAiOutput = runModule('services/reportAiOutput.ts', {
    './contentReports': contentReports, './actorScope': actorScope,
  }, { jsx: false });
  const theme = { LUXURY: deepStub(), RADIUS: deepStub(), SHADOWS: deepStub(), SPACING: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } };
  const reactNative = {
    ...createReactNativeStub(),
    PanResponder: { create: () => ({ panHandlers: {} }) },
  };
  const insets = { useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) };
  const reporting = runModule('contexts/AiOutputReportingContext.tsx', {
    ...renderer.runtimeModules,
    'react-native': reactNative,
    'react-native-safe-area-context': insets,
    '../services/reportAiOutput': reportAiOutput,
    '../services/contentReports': contentReports,
    '../services/actorScope': actorScope,
    './AuthSessionContext': { useAuthSession: () => ({}) },
    '../constants/theme': theme,
    '../services/responsiveLayout': { MODAL_MAX_WIDTH: 600 },
  });
  const report = runModule('components/vto/VtoReportResult.tsx', {
    ...renderer.runtimeModules,
    'react-native': reactNative,
    '../../contexts/AiOutputReportingContext': reporting,
    '../../constants/theme': theme,
  });

  const garment = { productRef: 'p1', imageUrl: 'https://example.test/a.png', category: 'tops' };
  const generate = () => { calls.generate += 1; };
  const vto = {
    status, requestId, garment, failure, canGenerate: true, isBusy: false,
    person: { sanitizedUri: 'file:///me.jpg' },
    result: status === 'success' ? { requestId, dataUri: 'data:image/png;base64,AAAA' } : null,
    generate, retry: generate, cancel() {}, dismiss() {}, clearPerson() {}, selectPerson() {},
  };
  const types = runModule('types/vto.ts', {}, { jsx: false });
  const named = (...names) => Object.fromEntries(names.map((name) => [name, name]));
  const { VirtualTryOnSheet } = runModule('components/vto/VirtualTryOnSheet.tsx', {
    ...renderer.runtimeModules,
    'react-native': reactNative,
    'react-native-safe-area-context': insets,
    '../luxury': named('InlineNotice', 'PrimaryButton', 'SecondaryButton', 'TertiaryButton'),
    '../../constants/theme': theme,
    '../../services/responsiveLayout': { MODAL_MAX_WIDTH: 600 },
    '../../services/haptics': { selectionTick() {}, successPulse() {}, warningPulse() {} },
    '../../services/openExternalUrl': { openExternalUrl: async () => true },
    '../../hooks/useReducedMotion': { useReducedMotion: () => true },
    '../../hooks/useVirtualTryOn': { useVirtualTryOn: () => vto },
    '../../hooks/useVtoOutfit': { useVtoSheetOutfit: () => ({ trayEnabled: false, selection: {} }) },
    './VtoOutfitTray': named('VtoOutfitTray'),
    '../../services/vto/vtoTelemetry': { emitVtoEvent() {} },
    '../../services/vto/vtoDecisionLoop': runModule('services/vto/vtoDecisionLoop.ts', { '../../types/vto': types }, { jsx: false }),
    '../../services/kplus/kplusTelemetry': { emitKPlusEvent() {} },
    '../../services/vto/vtoProgressStages': runModule('services/vto/vtoProgressStages.ts', { '../../types/vto': types }, { jsx: false }),
    '../../services/vto/vtoConsent': { hasVtoConsent: () => true, loadVtoConsent: async () => {}, grantVtoConsent: async () => {}, VTO_CONSENT_COPY: {} },
    './VtoReportResult': report,
    './VtoSaveToDressingRoom': named('VtoSaveToDressingRoom'),
    './VtoSilhouetteGuide': named('VtoSilhouetteGuide'),
    './VtoConsentStep': named('VtoConsentStep'),
    './VtoLiveErrorBoundary': named('VtoLiveErrorBoundary'),
    './VtoLivePanel': named('VtoLivePanel'),
    './VtoModeSelector': named('VtoModeSelector'),
    '../../hooks/useVtoLiveSession': { useVtoLiveSession: () => ({ exitLive() {}, session: null }) },
    '../../services/vto/vtoLiveGarment': { evaluateLiveGarmentEligibility: () => ({ eligible: false }) },
    '../../services/vto/vtoLiveCapability': { LIVE_VTO_UNAVAILABLE: { available: false }, resolveLiveVtoCapability: () => ({ available: false }) },
    '../../services/vto/vtoPhotoQuality': { VTO_PHOTO_QUALITY_COPY: {} },
    '../../types/vto': types,
  });
  const root = renderer.jsx(VirtualTryOnSheet, { visible: true, onClose() {}, garment, garmentTitle: 'Silk blouse', origin: 'closet' });
  const render = () => renderer.render(root);
  return {
    inserts, calls, render,
    unmount: () => renderer.unmount(),
    has: (id) => byTestId(render(), id).length > 0,
    async press(id) {
      const [node] = byTestId(render(), id);
      assert.ok(node, `no ${id} on screen`);
      node.props.onPress();
      await settle();
    },
    type(id, value) { byTestId(render(), id)[0].props.onChangeText(value); },
    switchAccount(id) { actorContext.advanceActorEpoch(id); session = { user: { id } }; },
  };
}

test('a finished try-on can be reported from the result, using the existing report record', async () => {
  const w = world();
  await w.press('vto-report-result');
  assert.match(textContent(w.render()), /REPORT TRY-ON/);
  await w.press('ai-output-report-reason-offensive_or_inappropriate');
  w.type('ai-output-report-notes', 'Shows my body in a way I did not ask for');
  await w.press('ai-output-report-submit');
  assert.ok(w.has('ai-output-report-success'), 'the customer is told it was received');
  assert.deepEqual(JSON.parse(JSON.stringify(w.inserts)), [{
    table: 'content_reports',
    row: {
      target_type: 'image',
      target_id: 'virtual_try_on:vtoreq_1_abc',
      reason_category: 'offensive',
      notes: 'Offensive or inappropriate: Shows my body in a way I did not ask for',
    },
  }], 'identifiers, a reason and the note only: no picture, photo, garment or reporter id');
  assert.deepEqual(w.calls, { generate: 0, network: 0 }, 'reporting starts no generation and calls no function');
});

test('every reason is accepted by the table, and is kept when there is no note', async () => {
  const migration = readSource('supabase/migrations/20260815233457_content_reports_ai_output.sql');
  assert.match(migration, /target_type in \([^)]*'image'/);
  assert.match(migration, /target_type <> 'ai_output' and ai_output_context is null/);
  const allowed = ['inappropriate', 'spam', 'harassment', 'offensive', 'other'];
  for (const reason of ['offensive_or_inappropriate', 'harmful_or_unsafe', 'incorrect_or_misleading', 'biased', 'other']) {
    const w = world();
    await w.press('vto-report-result');
    await w.press(`ai-output-report-reason-${reason}`);
    await w.press('ai-output-report-submit');
    assert.ok(allowed.includes(w.inserts[0].row.reason_category));
    assert.ok(w.inserts[0].row.notes);
    assert.equal('ai_output_context' in w.inserts[0].row, false);
  }
});

test('a report that did not arrive is never shown as sent', async () => {
  for (const options of [{ insertError: { code: '42501' } }, { signedIn: false }]) {
    const w = world(options);
    await w.press('vto-report-result');
    await w.press('ai-output-report-reason-other');
    await w.press('ai-output-report-submit');
    assert.ok(w.has('ai-output-report-error'));
    assert.equal(w.has('ai-output-report-success'), false);
  }
});

test('reporting the same try-on twice is received, not an error', async () => {
  const w = world({ insertError: { code: '23505' } });
  await w.press('vto-report-result');
  await w.press('ai-output-report-reason-other');
  await w.press('ai-output-report-submit');
  assert.ok(w.has('ai-output-report-success'));
});

test('an open report does not follow the phone to another account', async () => {
  const w = world();
  await w.press('vto-report-result');
  await w.press('ai-output-report-reason-other');
  const [submit] = byTestId(w.render(), 'ai-output-report-submit');
  w.switchAccount('22222222-2222-4222-8222-222222222222');
  submit.props.onPress();
  await settle();
  assert.equal(w.inserts.length, 0);
});

test('the report control and the label belong to a finished result only', () => {
  for (const status of ['idle', 'generating', 'failed', 'cancelled']) {
    const w = world({ status });
    assert.equal(w.has('vto-report-result'), false, status);
    assert.doesNotMatch(textContent(w.render()), LABEL, status);
    w.unmount();
  }
});

test('VAL-11: the AI label is the first line of the result, above the picture', () => {
  const tree = world().render();
  const [label] = byTestId(tree, 'vto-ai-label');
  assert.ok(label);
  assert.match(textContent(label), LABEL);
  const sheetScroll = byType(tree, 'ScrollView').find((node) => byTestId(node, 'vto-result-image').length);
  assert.ok(sheetScroll);
  const order = findAll(tree, (n) => ['vto-ai-label', 'vto-result-image'].includes(n.props?.testID)).map((n) => n.props.testID);
  assert.deepEqual(order, ['vto-ai-label', 'vto-result-image']);
  assert.equal(label.props.numberOfLines, undefined, 'larger text wraps instead of being cut');
});

test('VT-10: before spending a try-on the customer is told the whole picture is used', () => {
  const tree = world({ status: 'ready', requestId: null }).render();
  const order = findAll(tree, (n) => n.props?.testID === 'vto-whole-photo-notice' || n.props?.title === 'Try it on')
    .map((n) => n.props.testID || n.props.title);
  assert.equal(order[0], 'vto-whole-photo-notice', 'the notice comes before the button');
  assert.equal(order.length, 2, 'one notice, one button');
  assert.match(textContent(byTestId(tree, 'vto-whole-photo-notice')[0]), /Other pieces in it may appear in your result/);
  assert.equal(world().has('vto-whole-photo-notice'), false, 'a finished result does not repeat it');
});
