'use strict';

/**
 * B42-REF-03 CX-02: leaving a conversation opened ABOUT something (a scan result, a
 * try-on look) returns to that thing. It used to go Home on Android, and to the
 * conversation list on iOS, and the scan result was lost either way.
 *
 * NG-1 (native gate): the same holds on the list itself, where a first-time customer
 * is held by Elise's one-time question. Going Home from there closed the scan result
 * and cancelled the try-on running in it.
 *
 * Executes the real list screen and the real back handler over a small stack.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { byType, createReactNativeStub, createRenderer, deepStub, readSource, runModule, settle } = require('./helpers/componentRenderer');

function createStack(...routes) {
  const stack = [...routes];
  return {
    stack,
    router: {
      push: (href) => { stack.push(href); },
      replace: (href) => { stack[stack.length - 1] = href; },
      back: () => { stack.pop(); },
      canGoBack: () => stack.length > 1,
      dismissTo: (href) => { stack.splice(Math.max(0, stack.indexOf(href)) + 1); },
    },
  };
}

function loadHeader(renderer, nav, handlers) {
  return runModule('components/style-chat/StyleChatHeader.tsx', {
    ...renderer.runtimeModules,
    'react-native': {
      ...createReactNativeStub({ platformOS: 'android' }),
      BackHandler: { addEventListener: (_, fn) => { handlers.push(fn); return { remove() {} }; } },
    },
    '@react-navigation/native': { useFocusEffect: (effect) => renderer.react.useEffect(effect, [effect]) },
    'expo-router': { router: nav.router },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0 }) },
    '../../constants/theme': { LUXURY: deepStub(), RADIUS: deepStub(), SPACING: deepStub() },
    '../../constants/styleChat': { STYLE_CHAT_COPY: {} },
    '../../services/responsiveLayout': { CONTENT_MAX_WIDTH: 840 },
    '../../constants/elise': { ELISE_IDENTITY: {} },
    '../../hooks/useStylistIdentity': {},
    '../stylist/AnimatedStylistAvatar': {},
    '../../hooks/useStylistAvatarVisual': {},
    '../../contexts/AuthSessionContext': {},
  });
}

const paramsOf = (nav) => Object.fromEntries(new URLSearchParams(nav.stack.at(-1).split('?')[1] ?? ''));

/** Open the Elise list the way a screen does, with or without something to talk about. */
async function openElise(nav, { handoff = false, attachment = false, attachments = null, firstTime = false, createSession = async () => ({ id: 'new' }) } = {}) {
  const renderer = createRenderer();
  const handlers = [];
  const sessions = [{ id: 'old' }];
  const { default: Screen } = runModule('app/style-chat/index.tsx', {
    ...renderer.runtimeModules,
    'react-native': { ...createReactNativeStub(), Alert: {}, Linking: {} },
    'expo-router': {
      router: nav.router,
      useFocusEffect: (effect) => renderer.react.useEffect(effect, [effect]),
      useLocalSearchParams: () => paramsOf(nav),
    },
    'expo-status-bar': { StatusBar: 'StatusBar' },
    '../../components/style-chat/StyleChatHeader': {
      StyleChatHeader: 'Header',
      useStyleChatHomeBackHandler: loadHeader(renderer, nav, handlers).useStyleChatHomeBackHandler,
    },
    '../../components/style-chat/StyleChatSessionList': { StyleChatSessionList: 'SessionList' },
    '../../components/style-chat/GenderStylingContextPrompt': { GenderStylingContextPrompt: 'Prompt' },
    '../../components/luxury': { LuxuryScreen: 'Screen', PrivacyFooter: 'Footer' },
    '../../constants/theme': { LUXURY: deepStub() },
    '../../hooks/useStyleChatSessions': { useStyleChatSessions: () => ({ sessions, loading: false, error: null, createSession }) },
    '../../hooks/useGenderStylingContext': { useGenderStylingContext: () => ({ hasHydrated: true, isLoading: false, needsFirstUseAnswer: firstTime }) },
    '../../services/style-chat/styleChatHandoffContext': {
      getStyleChatHandoffContext: () => (handoff ? { source: 'camera' } : null),
      scanConversationTicket: () => null,
      bindScanConversation() {},
    },
    '../../services/style-chat/styleChatAttachmentStore': attachments ?? { peekAttachmentHandoff: () => (attachment ? { summary: {} } : null), discardAttachmentHandoff() {} },
    '../../services/style-chat/eliseComposerSeed': { hasEliseComposerSeed: () => false },
    '../../services/style-chat/eliseProductStylingHandoff': { hasPendingEliseProductStylingHandoff: () => false, bindEliseProductStylingHandoff() {} },
    '../../services/actorScope': { currentActorScopeKey: () => 'A#1' },
    '../../services/style-chat/sessionLaunchGuard': runModule('services/style-chat/sessionLaunchGuard.ts', {
      '../actorScope': { captureActorScope: () => ({}), isActorScopeCurrent: () => true },
    }),
    '../../services/style-chat/eliseVtoOfferBindings': {},
  });
  const tree = renderer.render(renderer.jsx(Screen, {}));
  await settle();
  return {
    list: byType(tree, 'SessionList')[0],
    question: byType(tree, 'Prompt')[0],
    leave() { renderer.unmount(); },
    pressAndroidBack() { if (!handlers.at(-1)()) nav.router.back(); },
  };
}

/** Press Android Back on the conversation now showing, as the platform would. */
function pressAndroidBack(nav) {
  const renderer = createRenderer();
  const handlers = [];
  const { useStyleChatHomeBackHandler } = loadHeader(renderer, nav, handlers);
  const params = paramsOf(nav);
  renderer.render(renderer.jsx(function Conversation() {
    useStyleChatHomeBackHandler({ current: false }, params.returnToOrigin === '1');
    return null;
  }, {}));
  if (!handlers.at(-1)()) nav.router.back();
}

test('Back from a conversation about a scan returns to that scan result', async () => {
  const nav = createStack('/', '/scan', '/style-chat');
  await openElise(nav, { handoff: true });
  assert.match(nav.stack.at(-1), /^\/style-chat\/new/);
  assert.equal(nav.stack.at(-2), '/scan', 'the iOS back gesture lands on the result, not on the conversation list');
  pressAndroidBack(nav);
  assert.equal(nav.stack.at(-1), '/scan');
});

test('a conversation opened from the Elise list still leaves to Home, and keeps the list behind it', async () => {
  const nav = createStack('/', '/style-chat');
  const { list } = await openElise(nav, { handoff: false });
  list.props.onSelectSession({ id: 'old' });
  assert.deepEqual(nav.stack, ['/', '/style-chat', '/style-chat/old']);
  pressAndroidBack(nav);
  assert.deepEqual(nav.stack, ['/']);
});

test('NG-1: Back from the one-time question returns a first-time customer to the scan result', async () => {
  const nav = createStack('/', '/scan', '/style-chat');
  const elise = await openElise(nav, { handoff: true, firstTime: true });
  assert.ok(elise.question, 'the question holds the customer on the list');
  elise.pressAndroidBack();
  assert.deepEqual(nav.stack, ['/', '/scan'], 'the scan screen, and the try-on running in it, is never removed');
});

test('NG-1: Back before the conversation has opened, or after it could not be, returns there too', async () => {
  for (const createSession of [() => new Promise(() => {}), async () => { throw new Error('offline'); }]) {
    const nav = createStack('/', '/scan', '/style-chat');
    (await openElise(nav, { handoff: true, createSession })).pressAndroidBack();
    assert.deepEqual(nav.stack, ['/', '/scan']);
  }
});

test('EL-02: Back returns to the saved look, outfit or closet piece Elise was opened about', async () => {
  for (const origin of ['/looks/1', '/stylist', '/library']) {
    for (const firstTime of [true, false]) {
      const nav = createStack('/', origin, '/style-chat');
      (await openElise(nav, { attachment: true, firstTime })).pressAndroidBack();
      assert.deepEqual(nav.stack, ['/', origin]);
    }
    const nav = createStack('/', origin, '/style-chat');
    (await openElise(nav, { attachment: true })).list.props.onSelectSession({ id: 'old' });
    pressAndroidBack(nav);
    assert.deepEqual(nav.stack, ['/', origin, '/style-chat'], 'the list first, then the look');
  }
});

const LOOK = { resolved: { attachmentType: 'look', lookId: '1' }, summary: { title: 'Look' }, createdAt: '' };
const loadAttachments = () => runModule('services/style-chat/styleChatAttachmentStore.ts', {});

test('EL-02: a look left without opening a conversation never reaches a later one', async () => {
  const attachments = loadAttachments();
  attachments.setAttachmentHandoff({ ...LOOK });
  const nav = createStack('/', '/looks/1', '/style-chat');
  const elise = await openElise(nav, { attachments });
  elise.pressAndroidBack();
  elise.leave();
  assert.equal(attachments.peekAttachmentHandoff(), null);
  const later = createStack('/', '/library', '/style-chat');
  (await openElise(later, { attachments })).pressAndroidBack();
  assert.deepEqual(later.stack, ['/'], 'ordinary Elise entry leaves to Home again');
});

test('EL-02: a conversation opened from the list still receives the look', async () => {
  const attachments = loadAttachments();
  attachments.setAttachmentHandoff({ ...LOOK });
  const elise = await openElise(createStack('/', '/looks/1', '/style-chat'), { attachments });
  elise.list.props.onSelectSession({ id: 'old' });
  elise.leave();
  assert.equal(attachments.consumeAttachmentHandoff()?.resolved.lookId, '1');
});

test('EL-02: leaving an earlier list never drops a newer look, and signing out drops any', async () => {
  const attachments = loadAttachments();
  attachments.setAttachmentHandoff({ ...LOOK });
  const first = await openElise(createStack('/', '/looks/1', '/style-chat'), { attachments });
  attachments.setAttachmentHandoff({ ...LOOK, resolved: { attachmentType: 'look', lookId: '2' } });
  first.leave();
  assert.equal(attachments.peekAttachmentHandoff()?.resolved.lookId, '2');
  attachments.resetAttachmentStore();
  assert.equal(attachments.peekAttachmentHandoff(), null);
});

test('Elise opened by itself still leaves to Home, for first-time and returning customers', async () => {
  for (const firstTime of [true, false]) {
    const nav = createStack('/', '/library', '/style-chat');
    (await openElise(nav, { handoff: false, firstTime })).pressAndroidBack();
    assert.deepEqual(nav.stack, ['/']);
  }
});

test('with nothing to return to, Back still goes Home instead of closing the app', () => {
  const nav = createStack('/style-chat/new?returnToOrigin=1');
  let home = 0;
  nav.router.dismissTo = () => { home += 1; };
  pressAndroidBack(nav);
  assert.equal(home, 1);
});

test('the conversation screen passes on where it was opened from', () => {
  const source = readSource('app/style-chat/[sessionId].tsx');
  assert.match(source, /useStyleChatHomeBackHandler\(isDeleteDialogOpenRef, returnToOrigin === '1'\)/);
});

/**
 * VAL-06: deleting a conversation shows the list. The list then forgot that Elise had
 * been opened from a scan, so Back went Home, which removed the scan screen and
 * cancelled the try-on running in it.
 */
function deleteConversation(nav) {
  const source = readSource('app/style-chat/[sessionId].tsx');
  const [, navigate] = /await deleteStyleChatSession\(sessionId\);[\s\S]*?(router\.replace\([^;]*\);)/.exec(source);
  // eslint-disable-next-line no-new-func
  new Function('router', 'returnToOrigin', navigate)(nav.router, paramsOf(nav).returnToOrigin);
}

for (const firstTime of [true, false]) {
  test(`VAL-06: after deleting a conversation about a scan, Back returns to the scan (first time: ${firstTime})`, async () => {
    const nav = createStack('/', '/scan', '/style-chat');
    await openElise(nav, { handoff: true });
    deleteConversation(nav);
    assert.match(nav.stack.at(-1), /^\/style-chat(\?|$)/, 'the list is shown');
    (await openElise(nav, { firstTime })).pressAndroidBack();
    assert.deepEqual(nav.stack, ['/', '/scan'], 'the scan screen, and the try-on running in it, is never removed');
  });
}

test('VAL-06: another conversation opened from that list also leads back to the scan', async () => {
  const nav = createStack('/', '/scan', '/style-chat');
  await openElise(nav, { handoff: true });
  deleteConversation(nav);
  const { list } = await openElise(nav);
  for (const open of [() => list.props.onSelectSession({ id: 'old' }), () => list.props.onNewSession()]) {
    open();
    await settle();
    assert.equal(nav.stack.length, 4, 'the conversation opens over the list');
    pressAndroidBack(nav);
    assert.ok(nav.stack.includes('/scan'));
  }
  (await openElise(nav)).pressAndroidBack();
  assert.deepEqual(nav.stack, ['/', '/scan']);
});

test('VAL-06: a conversation opened by itself still leaves to Home after it is deleted', async () => {
  const nav = createStack('/', '/library', '/style-chat');
  const { list } = await openElise(nav);
  list.props.onSelectSession({ id: 'old' });
  deleteConversation(nav);
  (await openElise(nav)).pressAndroidBack();
  assert.deepEqual(nav.stack, ['/']);
});
