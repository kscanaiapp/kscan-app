'use strict';

/**
 * B42-REF-03 CX-01: a screen opened FROM a scan result must be visible.
 *
 * The result surface is a native <Modal>. A pushed route does not remove it: on
 * iOS React Native dismisses a Modal only when it is told to hide or its host
 * leaves the view tree, so Elise, Recent Scans and Dressing Rooms opened from a
 * result were presented UNDER it. The surface therefore follows screen focus.
 *
 * The native presentation cannot be observed from Node. These tests execute the
 * real component and the real app.js gate and pin what they ask the platform for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  byTestId,
  byType,
  createReactNativeStub,
  createRenderer,
  deepStub,
  jsxAttribute,
  jsxElementsNamed,
  parseSource,
  readSource,
  runModule,
  settle,
  textContent,
} = require('./helpers/componentRenderer');

function loadSurface(renderer, platformOS, world, Modal = 'Modal') {
  return runModule('components/scan-results/ResultSurfaceModal.tsx', {
    ...renderer.runtimeModules,
    'react-native': { ...createReactNativeStub({ platformOS }), Modal },
    '@react-navigation/native': { useIsFocused: () => world.focused },
    '../../hooks/useVtoSessionStatus': { useVtoSessionStatus: () => ({ status: world.tryOn }) },
    '../../contexts/AiOutputReportingContext': { AiOutputReportProvider: ({ children }) => children },
  });
}

function mountSurface({ platformOS = 'ios' } = {}) {
  const renderer = createRenderer();
  const world = { focused: true, tryOn: 'idle', mounts: 0 };
  // A stand-in Modal that counts how often React creates a fresh one.
  function Modal({ children }) {
    renderer.react.useEffect(() => { world.mounts += 1; }, []);
    return children;
  }
  const { ResultSurfaceModal } = loadSurface(renderer, platformOS, world, Modal);
  const render = (next = {}) => {
    Object.assign(world, next);
    const [modal] = byType(renderer.render(renderer.jsx(ResultSurfaceModal, {
      onRequestClose() {},
      children: renderer.jsx('View', { testID: 'result' }),
    })), Modal);
    return modal;
  };
  return { render, world };
}

const shown = (modal) => modal.props.visible !== false;

test('the result steps aside while another screen is open, and is there again on return', () => {
  const { render } = mountSurface();
  assert.equal(shown(render()), true);
  assert.equal(shown(render({ focused: false })), false);
  const back = render({ focused: true });
  assert.equal(shown(back), true);
  assert.equal(byTestId(back, 'result').length, 1);
});

test('leaving never tears down a try-on that is still running inside the result', () => {
  for (const tryOn of ['preparing', 'generating', 'validating_result']) {
    const { render } = mountSurface();
    render({ tryOn });
    assert.equal(shown(render({ focused: false })), true, `${tryOn}: hiding would unmount and cancel it`);
    for (const ended of ['success', 'failed', 'cancelled', 'ready']) {
      const other = mountSurface();
      other.render({ tryOn });
      other.render({ focused: false });
      assert.equal(shown(other.render({ tryOn: ended })), false, `${tryOn} -> ${ended}: the open screen is revealed`);
    }
  }
});

/** The shipping try-on store, with only its transport and media faked. */
function realTryOnStore() {
  const types = runModule('types/vto.ts', {});
  const eligibility = runModule('services/vto/vtoEligibility.ts', { '../../types/vto': types });
  return runModule('services/vto/vtoRequestStore.ts', {
    '../actorContext': runModule('services/actorContext.js', {}),
    '../../types/vto': types,
    './vtoClient': { requestVtoGeneration() { throw new Error('no real request in a test'); } },
    './vtoEligibility': eligibility,
    './vtoFailures': runModule('services/vto/vtoFailures.ts', { '../../types/vto': types }),
    './vtoPersonInput': {
      buildVtoPersonPayload: async () => ({ ok: true, dataUri: 'data:image/jpeg;base64,AA', transientUri: 'file:///t.jpg' }),
      releaseVtoPersonInput: async () => {},
    },
    './vtoTelemetry': { dimensionBucket: () => 'le1024', emitVtoEvent() {} },
  });
}

test('a finished try-on does not cover the next screen, and its paid picture is kept', async () => {
  const store = realTryOnStore();
  const garment = { productRef: 'coat', imageUrl: 'https://cdn.example.com/coat.jpg', category: 'coat' };
  let requests = 0;
  store.setVtoPersonInput({ sanitizedUri: 'file:///p.jpg', width: 10, height: 10 }, garment, 'scan_result');
  await store.startVtoGeneration({
    garment,
    origin: 'scan_result',
    generate: async () => {
      requests += 1;
      return { ok: true, provider: 'mock', dataUri: 'data:image/png;base64,AA', mediaType: 'image/png', width: 1, height: 1, latencyMs: 1 };
    },
  });
  assert.equal(store.getVtoSnapshot().status, 'success');
  // Closing the sheet, or unmounting it, runs exactly this. The store keeps 'success'.
  store.leaveVtoSurface();
  assert.equal(store.getVtoSnapshot().status, 'success');

  const { render } = mountSurface();
  render({ tryOn: store.getVtoSnapshot().status });
  assert.equal(shown(render({ focused: false })), false, 'the opened screen must be visible');
  assert.equal(shown(render({ focused: true })), true);
  assert.equal(store.getVtoSnapshot().result.dataUri, 'data:image/png;base64,AA', 'Try It On shows it again');
  assert.equal(requests, 1, 'nothing is generated twice');
});

test('a try-on started on the screen that was opened never brings the hidden result back over it', () => {
  const { render } = mountSurface();
  render();
  render({ focused: false });
  assert.equal(shown(render({ tryOn: 'generating' })), false);
  assert.equal(shown(render({ tryOn: 'success' })), false);
});

// Android drops the dialog when the screen beneath is detached and does not show it
// again by itself. Any native property update makes it do so (ReactModalHostManager
// onAfterUpdateTransaction -> showOrUpdate). A NEW Modal would show too, but it would
// unmount the running try-on, which cancels a generation the customer may be charged for.
test('Android presents a kept surface again on return without cancelling the try-on', () => {
  const { render, world } = mountSurface({ platformOS: 'android' });
  const before = render({ tryOn: 'generating' }).props.testID;
  render({ focused: false });
  render({ focused: true });
  const back = render();
  assert.equal(shown(back), true);
  assert.notEqual(back.props.testID, before, 'a native property must change, or the dialog stays gone');
  assert.equal(world.mounts, 1, 'the running try-on is never remounted');
});

/**
 * On iOS the result covers whatever is opened from it while a try-on is running (see
 * above), so those buttons would look dead for as long as it runs. They are turned
 * off, with the reason, and come back by themselves.
 */
test('only iOS holds navigation, and only while a try-on is running', () => {
  for (const [platformOS, status, held] of [
    ['ios', 'preparing', true], ['ios', 'generating', true], ['ios', 'validating_result', true],
    ['ios', 'idle', false], ['ios', 'ready', false], ['ios', 'success', false], ['ios', 'failed', false], ['ios', 'cancelled', false],
    ['android', 'preparing', false], ['android', 'generating', false], ['android', 'validating_result', false],
  ]) {
    const renderer = createRenderer();
    const { useNavigationHeldByTryOn } = loadSurface(renderer, platformOS, { focused: true, tryOn: status });
    let actual;
    renderer.render(renderer.jsx(function Probe() { actual = useNavigationHeldByTryOn(); return null; }, {}));
    assert.equal(actual, held, `${platformOS} ${status}`);
  }
});

function renderActionRow(props) {
  const renderer = createRenderer();
  const { ScanResultActionRow } = runModule('components/scan-results/ScanResultActionRow.tsx', {
    ...renderer.runtimeModules,
    'react-native': createReactNativeStub(),
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    '../../constants/theme': { LUXURY: deepStub(), RADIUS: deepStub(), SHADOWS: deepStub(), SPACING: deepStub() },
  });
  const tree = renderer.render(renderer.jsx(ScanResultActionRow, {
    onSave() {}, saveLabel: 'View Recent Scans', saveOpensScreen: true,
    onFindSimilar() {}, onAskStyleChat() {}, onAddToDressingRoom() {}, ...props,
  }));
  return {
    off: byType(tree, 'TouchableOpacity').filter((button) => button.props.disabled).map((button) => {
      assert.equal(button.props.accessibilityState.disabled, true);
      assert.match(button.props.accessibilityLabel, /Unavailable: Your try-on is still running/);
      return textContent(button);
    }),
    reason: byTestId(tree, 'scan-result-navigation-held'),
  };
}

test('while navigation is held, buttons that open another screen are off and say why', () => {
  const held = renderActionRow({ navigationHeld: true });
  assert.deepEqual(held.off, ['View Recent Scans', 'Ask Elise'], 'Find Similar and Add to Dressing Room stay on this screen');
  assert.equal(textContent(held.reason[0]), 'Your try-on is still running. You can open Elise and other screens when it finishes.');
  assert.equal(held.reason[0].props.accessibilityLiveRegion, 'polite');

  assert.deepEqual(renderActionRow({ navigationHeld: true, saveOpensScreen: false, saveLabel: 'Save Item' }).off, ['Ask Elise'], 'saving opens nothing');

  const free = renderActionRow({ navigationHeld: false });
  assert.deepEqual(free.off, []);
  assert.equal(free.reason.length, 0);
});

test('no reason is shown when nothing on the row opens another screen', () => {
  const row = renderActionRow({ navigationHeld: true, onAskStyleChat: undefined, saveOpensScreen: false, saveLabel: 'Save Item' });
  assert.deepEqual(row.off, []);
  assert.equal(row.reason.length, 0);
});

test('"Style this with Elise" in the scan details is held the same way', () => {
  for (const navigationHeld of [true, false]) {
    const [style, refine] = byType(mountReview({ navigationHeld }).render(), 'Pressable');
    assert.equal(textContent(style), 'Style this with Elise');
    assert.equal(style.props.disabled, navigationHeld);
    assert.equal(style.props.accessibilityState.disabled, navigationHeld);
    assert.equal(Boolean(refine.props.disabled), false, 'refining stays on this screen');
  }
});

test('the result passes the same hold to every place that opens another screen', () => {
  const source = parseSource(readSource('components/scan-results/ScanResultV2.tsx'));
  assert.match(readSource('components/scan-results/ScanResultV2.tsx'), /const navigationHeld = useNavigationHeldByTryOn\(\);/);
  const holders = [
    ...jsxElementsNamed(source, 'ScanResultActionRow'),
    ...jsxElementsNamed(source, 'detail.ScanReviewPanel'),
    ...jsxElementsNamed(source, 'PurchaseOptionsPanel').filter((panel) => jsxAttribute(panel, 'ownershipById')),
  ];
  assert.equal(holders.length, 3);
  for (const element of holders) assert.equal(jsxAttribute(element, 'navigationHeld').initializer.getText(), '{navigationHeld}');
  const [review] = jsxElementsNamed(parseSource(readSource('components/scan-results/ScanReviewPanel.tsx')), 'PurchaseOptionsPanel');
  assert.equal(jsxAttribute(review, 'navigationHeld').initializer.getText(), '{navigationHeld}');
  const [result] = jsxElementsNamed(parseSource(readSource('app.js')), 'ScanResultV2');
  assert.equal(jsxAttribute(result, 'saveOpensScreen').initializer.getText(), '{Boolean(batchResultVisible ? activeBatchSavedId : savedScanId)}');
});

test('Scanner keeps the result on screen while it re-reads the media choices, and gates everything else', () => {
  const source = readSource('app.js');
  const gate = /if \((!scannerMediaChoices[^{]*)\) \{\s*return \(/.exec(source)?.[1];
  assert.ok(gate, 'the media choices gate was not found');
  // eslint-disable-next-line no-new-func
  const blocks = new Function('scannerMediaChoices', 'status', 'cameraRequired', `return Boolean(${gate});`);
  assert.equal(blocks(null, 'result', false), false, 'returning to a result must not replace it with a loading view');
  for (const status of ['idle', 'capturing', 'preview', 'processing', 'error', 'non-fashion']) {
    assert.equal(blocks(null, status, false), true, `${status} stays closed until the choices are read`);
  }
  assert.equal(blocks(null, 'result', true), true, 'a result that would show the live camera stays closed');
  assert.equal(blocks({ camera: true, photos: true }, 'idle', true), false);
});

/**
 * Stepping aside unmounts what is inside the result. Alternatives the customer asked
 * for came from a shopping search, so they are held by the result itself: asking
 * again only because they opened another screen would be a second paid search.
 */
function mountReview(props = {}) {
  const renderer = createRenderer();
  const handle = {};
  const review = { actor: 'A#1', details: [], roles: [], same: 0, changes: ['pre_owned'], category: 'Coat' };
  const world = { searches: 0, open: true, respond: null };
  const { ScanReviewPanel } = runModule('components/scan-results/ScanReviewPanel.tsx', {
    ...renderer.runtimeModules,
    'react-native': createReactNativeStub(),
    'expo-router': { router: { push() {} } },
    '../../constants/theme': { LUXURY: { typography: {}, colors: {} }, SPACING: {} },
    '../../services/actorScope': { currentActorScopeKey: () => 'A#1' },
    '../../services/style-chat/styleChatHandoffContext': { prepareScanConversation: () => true },
    '../../services/supabaseClient': { supabase: {
      auth: { getSession: async () => ({ data: { session: { access_token: 'fixture', user: { id: 'A' } } } }) },
      functions: { invoke: () => {
        world.searches += 1;
        return new Promise((resolve) => { world.respond = resolve; });
      } },
    } },
    '../../services/commerceHydration': { normalizeCommerceHydrationResponse: () => ({ purchaseOptions: [{ id: 'alt' }] }) },
    '../../services/scanContextReview': {
      currentScan: (candidate) => (candidate === handle ? review : null),
      listingNotes: () => new Map(),
      matchEvidence: () => new Map(),
      refinementBody: () => ({}),
      scanStylingDraft: () => '',
    },
    './types': { mapRawProductToPurchaseOption: (product) => product },
    './PurchaseOptionsPanel': { PurchaseOptionsPanel: 'PurchaseOptionsPanel' },
  });
  let visit = 0;
  function Result() {
    const [refinement, setRefinement] = renderer.react.useState(undefined);
    return world.open
      ? renderer.jsx(ScanReviewPanel, { handle, refinement, onRefinement: setRefinement, ...props }, `visit-${visit}`)
      : null;
  }
  const render = () => renderer.render(renderer.jsx(Result, {}));
  return {
    world,
    render,
    refine: () => byType(render(), 'Pressable').at(-1).props.onPress(),
    leaveAndReturn() {
      renderer.unmount();
      world.open = false;
      render();
      visit += 1;
      world.open = true;
      return render();
    },
  };
}

test('alternatives already found are still there after opening another screen, with no second search', async () => {
  const { world, render, refine, leaveAndReturn } = mountReview();
  refine();
  await settle();
  world.respond({ data: { status: 'completed', scannerRefinement: {
    contractVersion: 'scanner_contextual_intelligence_v2', status: 'applied',
    visualRecognitionRepeated: false, reusedScanContext: true,
  } } });
  await settle();
  assert.equal(byType(render(), 'PurchaseOptionsPanel').length, 1);
  assert.equal(byType(leaveAndReturn(), 'PurchaseOptionsPanel').length, 1);
  assert.equal(world.searches, 1);
});

test('a search interrupted by leaving does not come back as still running', async () => {
  const { refine, render, leaveAndReturn } = mountReview();
  refine();
  await settle();
  assert.match(textContent(render()), /Checking alternatives/);
  assert.doesNotMatch(textContent(leaveAndReturn()), /Checking alternatives/);
});

test('the result holds the alternatives above the Modal that unmounts them', () => {
  const [panel] = jsxElementsNamed(parseSource(readSource('components/scan-results/ScanResultV2.tsx')), 'detail.ScanReviewPanel');
  assert.ok(panel);
  assert.equal(jsxAttribute(panel, 'refinement').initializer.getText(), '{refinement}');
  assert.equal(jsxAttribute(panel, 'onRefinement').initializer.getText(), '{setRefinement}');
});
