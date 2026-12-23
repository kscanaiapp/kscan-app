'use strict';

/** B42-REF-03 CX-05: continuing from, and returning to, where the customer was. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { byTestId, createReactNativeStub, createRenderer, runModule } = require('./helpers/componentRenderer');

const theme = { LUXURY: { typography: {}, colors: {} }, SPACING: {}, RADIUS: {} };

test("an Elise action opens once per visit and works again after coming back", () => {
  const renderer = createRenderer();
  const pushed = [];
  let onFocus = null;
  const { StyleChatActionCards } = runModule('components/style-chat/StyleChatActionCards.tsx', {
    ...renderer.runtimeModules,
    'react-native': createReactNativeStub(),
    'expo-router': { router: { push: (to) => pushed.push(to) }, useFocusEffect: (effect) => { onFocus = effect; } },
    '../../constants/theme': theme,
    '../../services/styleMemoryEvents': { recordAiStylistEvent: async () => {} },
    '../../constants/elise': { ELISE_STRUCTURED_ACTION_LABELS: { open_stylist: 'Open Stylist' } },
  });
  const card = () => byTestId(renderer.render(renderer.jsx(StyleChatActionCards, { actions: [{ type: 'open_stylist' }] })), 'stylechat-action-card')[0];
  card().props.onPress();
  assert.equal(card().props.disabled, true, 'a second tap on the way out does nothing');
  card().props.onPress();
  assert.equal(pushed.length, 1);
  assert.ok(onFocus, 'the cards must notice the customer coming back');
  onFocus();
  assert.equal(card().props.disabled, false);
  card().props.onPress();
  assert.equal(pushed.length, 2);
});
