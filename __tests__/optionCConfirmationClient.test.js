// Build 42 Option C (mobile): Elise-proposed Watchlist save, confirmed by the
// customer on an inline card. The real contract module, the real provider
// transport, the real card component, and the hook/bubble wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  byTestId,
  findAll,
  createReactNativeStub,
  createRenderer,
  deepStub,
  runModule,
  settle,
  textContent,
} = require('./helpers/componentRenderer');

const ROOT = path.resolve(__dirname, '..');
const contract = runModule('services/style-chat/optionCConfirmation.ts', {}, { jsx: false });

const CONV = '11111111-1111-4111-8111-111111111111';
const PID = '22222222-2222-4222-8222-222222222222';
const H = 'a'.repeat(64);
const E = 'b'.repeat(64);
const EXPIRES = Date.now() + 600_000;
const delivery = (extra = {}) => ({
  version: 'oc02-proposal-delivery-v1',
  status: 'awaiting_confirmation',
  conversationId: CONV,
  proposalId: PID,
  revision: 0,
  expiresAt: EXPIRES,
  resultNumber: 2,
  executed: false,
  ...extra,
});
const presented = (extra = {}) => ({
  version: 'oc02-confirmation-v1',
  proposalId: PID,
  state: 'awaiting_approval',
  revision: 1,
  snapshotHash: H,
  capability: 'save_watchlist',
  expiresAt: Date.now() + 600_000,
  confirmationToken: 'tok.synthetic',
  executionHash: E,
  display: {
    title: 'Air Jordan 1 Retro High OG',
    merchant: 'KicksCrew',
    price: '180.00',
    currency: 'USD',
    host: 'www.kickscrew.com',
    imageUrl: 'https://cdn.kickscrew.com/aj1.jpg',
    changesCustomerData: true,
    effect: 'Adds this item to your Watchlist (just watching, no price alert).',
    requires: ['k_plus', 'ai_processing_consent'],
  },
  executed: false,
  ...extra,
});
const decided = (execution) => ({
  version: 'oc02-confirmation-v1',
  proposalId: PID,
  state: 'handed_off',
  revision: 3,
  snapshotHash: H,
  executionHash: E,
  execution,
  executed: false,
});
const completed = { state: 'completed', effect: 'created', reason: null, canClaimCompletion: true, watchId: 'w1' };
const httpError = (status, code) => ({
  context: new Response(JSON.stringify({ version: 'oc02-confirmation-v1', error: code, executed: false }), { status }),
});

// ── Contract ─────────────────────────────────────────────────────────────────

test('delivery: only the closed v1 shapes are accepted; anything claiming execution is refused', () => {
  assert.equal(contract.parseOptionCDelivery(delivery()).status, 'awaiting_confirmation');
  for (const bad of [
    null, 'x', delivery({ version: 'oc02-proposal-delivery-v2' }), delivery({ executed: true }),
    delivery({ proposalId: 'p_1' }), delivery({ conversationId: 'not-a-uuid' }), delivery({ revision: -1 }),
    delivery({ resultNumber: 0 }), delivery({ status: 'saved' }),
    { version: 'oc02-proposal-delivery-v1', status: 'denied', reason: 'other', executed: false },
    { version: 'oc02-proposal-delivery-v1', status: 'not_watchable', fallback: 'buy_now', resultNumber: 1, executed: false },
  ]) assert.equal(contract.parseOptionCDelivery(bad), null, JSON.stringify(bad));
  const block = contract.toOptionCBlock(contract.parseOptionCDelivery(delivery()));
  assert.equal(block.type, 'elise_option_c_proposal');
  assert.deepEqual(contract.parseOptionCBlock(block), contract.parseOptionCDelivery(delivery()));
  assert.equal(contract.parseOptionCBlock({ ...block, executed: true }), null);
});

test('presented view: renders only the bound write; non-https images and malformed hashes are dropped or refused', () => {
  const v = contract.parsePresented(presented());
  assert.equal(v.display.title, 'Air Jordan 1 Retro High OG');
  assert.equal(v.display.imageUrl, 'https://cdn.kickscrew.com/aj1.jpg');
  assert.equal(contract.parsePresented(presented({ display: { ...presented().display, imageUrl: 'http://x/y.jpg' } })).display.imageUrl, null);
  for (const bad of [presented({ executed: true }), presented({ executionHash: 'zz' }), presented({ state: 'approved' }), presented({ display: { ...presented().display, changesCustomerData: false } })]) {
    assert.equal(contract.parsePresented(bad), null);
  }
});

test('completion is claimable only from OC-03 evidence', () => {
  assert.equal(contract.isCompleted(completed), true);
  assert.equal(contract.isCompleted({ ...completed, effect: 'already_watched' }), true);
  for (const e of [null, { ...completed, canClaimCompletion: false }, { ...completed, state: 'reserved' }, { ...completed, effect: 'none' }, { state: 'not_started', effect: 'none', canClaimCompletion: false }]) {
    assert.equal(contract.isCompleted(e), false, JSON.stringify(e));
  }
});

// ── Confirmation client ──────────────────────────────────────────────────────

function fakeInvoke(responses) {
  const calls = [];
  const invoke = async (name, options) => {
    calls.push({ name, ...options });
    const next = responses.shift();
    return typeof next === 'function' ? next(options) : next;
  };
  return { invoke, calls };
}
let n = 0;
const opId = () => `33333333-3333-4333-8333-${String(++n).padStart(12, '0')}`;

test('client: present then approve echoes exactly the presented hashes and token, with the capability header', async () => {
  const { invoke, calls } = fakeInvoke([
    { data: presented(), error: null },
    { data: decided(completed), error: null },
  ]);
  const client = contract.createOptionCClient(invoke, opId);
  const p = await client.present(contract.parseOptionCDelivery(delivery()));
  assert.equal(p.ok, true);
  const outcome = await client.approve(CONV, p.view);
  assert.deepEqual(outcome, { kind: 'saved', alreadyWatched: false });
  assert.equal(calls[0].name, 'option-c-confirmation');
  assert.deepEqual(calls[0].headers, { 'X-KScan-Client-Capabilities': 'oc02-confirmation-v1' });
  assert.deepEqual(Object.keys(calls[0].body).sort(), ['action', 'conversationId', 'expectedRevision', 'operationId', 'proposalId']);
  assert.deepEqual(calls[1].body, {
    action: 'decide', conversationId: CONV, proposalId: PID, expectedRevision: 1, snapshotHash: H,
    operationId: calls[1].body.operationId, decision: 'approve', confirmationToken: 'tok.synthetic', executionHash: E,
  });
});

test('client: a lost approval response resumes once with the SAME operation id; never claims success without evidence', async () => {
  const { invoke, calls } = fakeInvoke([
    { data: null, error: new Error('network down') },
    { data: { version: 'oc02-confirmation-v1', proposalId: PID, execution: completed, executed: false }, error: null },
  ]);
  const client = contract.createOptionCClient(invoke, opId);
  const outcome = await client.approve(CONV, contract.parsePresented(presented()));
  assert.equal(outcome.kind, 'saved');
  assert.equal(calls[1].body.action, 'execute');
  assert.equal(calls[1].body.approvalOperationId, calls[0].body.operationId);
  assert.equal(calls[1].body.approvedRevision, 2);
  // Both lost: pending, not saved.
  const lost = fakeInvoke([{ data: null, error: new Error('x') }, { data: null, error: new Error('y') }]);
  assert.deepEqual(await contract.createOptionCClient(lost.invoke, opId).approve(CONV, contract.parsePresented(presented())), { kind: 'pending' });
  // Execution OFF on the server: approved but not executed -> pending, not saved.
  const off = fakeInvoke([{ data: decided({ state: 'not_started', effect: 'none', reason: 'execution_disabled', canClaimCompletion: false }), error: null }]);
  assert.deepEqual(await contract.createOptionCClient(off.invoke, opId).approve(CONV, contract.parsePresented(presented())), { kind: 'pending' });
  // A server error code is reported, and never resumed as if lost.
  const changed = fakeInvoke([{ data: null, error: httpError(409, 'target_changed') }]);
  assert.deepEqual(await contract.createOptionCClient(changed.invoke, opId).approve(CONV, contract.parsePresented(presented())), { kind: 'failed', code: 'target_changed' });
  assert.equal(changed.calls.length, 1);
  assert.match(contract.failureCopy('target_changed'), /nothing was saved/i);
});

test('client: a response that claims execution or has the wrong version is refused', async () => {
  for (const data of [{ ...presented(), executed: true }, { ...presented(), version: 'oc02-confirmation-v2' }]) {
    const { invoke } = fakeInvoke([{ data, error: null }]);
    const r = await contract.createOptionCClient(invoke, opId).present(contract.parseOptionCDelivery(delivery()));
    assert.deepEqual(r, { ok: false, code: 'invalid_response' });
  }
});

// ── Provider transport (flag OFF is byte-identical) ──────────────────────────

function loadProvider(invoke, flag) {
  return runModule('services/style-chat/providers/edgeStyleChatProvider.ts', {
    '../../supabaseClient': { supabase: { functions: { invoke } } },
    '../../../constants/styleChat': require('../constants/styleChat.ts'),
    '../../../constants/featureFlags': { ELISE_ADVICE_METADATA_CLIENT_V1: false, OPTION_C_CONFIRMATION_CLIENT_V1: flag },
    '../styleChatErrors': { getFriendlyStyleChatError: () => 'error' },
    '../../../types/styleChatAttachments': require('../types/styleChatAttachments.ts'),
    '../../../types/fashionIdentificationV2': { ELISE_FASHION_CONTEXT_V2: 'elise-fashion-context-v2' },
    '../eliseFashionContextV2': { prepareContextForTransport: () => ({ kind: 'invalid' }) },
  }, { jsx: false }).EdgeStyleChatProvider;
}
const reply = { status: 'success', message: { sender: 'assistant', content: "It's ready for you to review.", model: 'm', tokenEstimate: 3 }, usage: { messagesUsed: 1, messagesLimit: 50 }, optionCProposal: delivery() };

test('provider: flag OFF sends only the OC-01 capability and drops any optionCProposal', async () => {
  const calls = [];
  const Provider = loadProvider(async (_n, o) => { calls.push(o); return { data: reply, error: null }; }, false);
  const r = await new Provider().generateReply({ sessionId: CONV, message: 'save the second one' });
  assert.deepEqual(calls[0].headers, { 'X-KScan-Client-Capabilities': 'oc01-products-v1' });
  assert.equal('optionCProposal' in r, false);
});

test('provider: flag ON advertises both capabilities and passes the delivery through for the hook to validate', async () => {
  const calls = [];
  const Provider = loadProvider(async (_n, o) => { calls.push(o); return { data: reply, error: null }; }, true);
  const r = await new Provider().generateReply({ sessionId: CONV, message: 'save the second one' });
  assert.deepEqual(calls[0].headers, { 'X-KScan-Client-Capabilities': 'oc01-products-v1, oc02-confirmation-v1' });
  assert.deepEqual(calls[0].body, { sessionId: CONV, message: 'save the second one' });
  assert.deepEqual(r.optionCProposal, delivery());
});

test('flag is default OFF, exact-string opt-in, and set by no EAS profile', () => {
  const flags = fs.readFileSync(path.join(ROOT, 'constants/featureFlags.ts'), 'utf8');
  assert.match(flags, /export const OPTION_C_CONFIRMATION_CLIENT_V1 =\s*process\.env\.EXPO_PUBLIC_OPTION_C_CONFIRMATION_CLIENT_V1 === 'true';/);
  assert.equal(fs.readFileSync(path.join(ROOT, 'eas.json'), 'utf8').includes('OPTION_C'), false);
  const hook = fs.readFileSync(path.join(ROOT, 'hooks/useStyleChat.ts'), 'utf8');
  assert.match(hook, /const optionCProposal = parseOptionCDelivery\(result\.optionCProposal\);/);
  const bubble = fs.readFileSync(path.join(ROOT, 'components/style-chat/StyleChatBubble.tsx'), 'utf8');
  assert.match(bubble, /OPTION_C_CONFIRMATION_CLIENT_V1 \? parseOptionCBlock\(block\) : null/);
});

// ── Inline confirmation card ─────────────────────────────────────────────────

function renderCard(d, client) {
  const renderer = createRenderer();
  const InlineNotice = (props) => ({ type: 'InlineNotice', props, key: null });
  const LuxuryButton = (props) => ({ type: 'LuxuryButton', props, key: null });
  const mod = runModule('components/style-chat/EliseOptionCProposalBlock.tsx', {
    ...renderer.runtimeModules,
    'react-native': createReactNativeStub(),
    'expo-crypto': { randomUUID: opId },
    '../../constants/theme': { LUXURY: deepStub(), RADIUS: deepStub(), SPACING: deepStub() },
    '../luxury/InlineNotice': { InlineNotice },
    '../luxury/LuxuryButton': { LuxuryButton },
    '../../services/supabaseClient': { supabase: { functions: { invoke: async () => { throw new Error('must use injected client'); } } } },
    '../../services/style-chat/optionCConfirmation': contract,
  });
  const element = { type: mod.EliseOptionCProposalBlock, props: { delivery: d, client }, key: null };
  return { renderer, element, render: () => renderer.render(element) };
}
const press = (tree, id) => byTestId(tree, id)[0].props.onPress();
const notices = (tree, id) => findAll(tree, (x) => x.type === 'InlineNotice' && x.props.testID === id);

test('card: review shows the bound write; approval says "Saved" only with OC-03 evidence', async () => {
  const { invoke } = fakeInvoke([{ data: presented(), error: null }, { data: decided(completed), error: null }]);
  const card = renderCard(contract.parseOptionCDelivery(delivery()), contract.createOptionCClient(invoke, opId));
  let tree = card.render();
  assert.match(textContent(tree), /prepared a Watchlist save for result 2/);
  assert.doesNotMatch(textContent(tree), /saved to your watchlist/i);
  press(tree, 'elise-option-c-review-open');
  await settle();
  tree = card.render();
  assert.equal(textContent(byTestId(tree, 'elise-option-c-title')), 'Air Jordan 1 Retro High OG');
  assert.match(textContent(byTestId(tree, 'elise-option-c-merchant')), /KicksCrew · www\.kickscrew\.com/);
  assert.match(textContent(byTestId(tree, 'elise-option-c-price')), /\$180\.00/);
  assert.match(textContent(tree), /Nothing is bought/);
  assert.doesNotMatch(textContent(tree), /buy now|checkout|add to cart|price alert set/i);
  press(tree, 'elise-option-c-approve');
  await settle();
  tree = card.render();
  const done = notices(tree, 'elise-option-c-saved');
  assert.equal(done.length, 1);
  assert.equal(done[0].props.body, 'Saved to your Watchlist.');
});

test('card: declining, execution OFF and a changed listing never say saved', async () => {
  for (const [second, id, pattern] of [
    [{ data: { ...decided(undefined), state: 'rejected' }, error: null }, 'elise-option-c-declined', /Not saved/],
    [{ data: decided({ state: 'not_started', effect: 'none', reason: 'execution_disabled', canClaimCompletion: false }), error: null }, 'elise-option-c-pending', /couldn't confirm the save/],
    [{ data: null, error: httpError(409, 'target_changed') }, 'elise-option-c-failed', /nothing was saved/i],
  ]) {
    const { invoke } = fakeInvoke([{ data: presented(), error: null }, second]);
    const card = renderCard(contract.parseOptionCDelivery(delivery()), contract.createOptionCClient(invoke, opId));
    let tree = card.render();
    press(tree, 'elise-option-c-review-open');
    await settle();
    tree = card.render();
    press(tree, id === 'elise-option-c-declined' ? 'elise-option-c-reject' : 'elise-option-c-approve');
    await settle();
    tree = card.render();
    const notice = notices(tree, id);
    assert.equal(notice.length, 1, id);
    assert.match(notice[0].props.body, pattern);
    assert.doesNotMatch(notice[0].props.body, /^Saved/);
  }
});

test('card: non-actionable deliveries render a notice only, with no confirmation control', () => {
  for (const d of [
    { version: 'oc02-proposal-delivery-v1', status: 'not_watchable', fallback: 'use_existing_save_control', resultNumber: 1, executed: false },
    { version: 'oc02-proposal-delivery-v1', status: 'denied', reason: 'consent_or_entitlement_required', executed: false },
    { version: 'oc02-proposal-delivery-v1', status: 'needs_selection', executed: false },
  ]) {
    const card = renderCard(contract.parseOptionCDelivery(d), contract.createOptionCClient(async () => { throw new Error('no I/O'); }, opId));
    const tree = card.render();
    assert.equal(notices(tree, `elise-option-c-${d.status}`).length, 1);
    assert.equal(byTestId(tree, 'elise-option-c-review-open').length, 0);
  }
});

test('card: a fast double tap sends exactly one decision; the real outcome is never overwritten', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { invoke, calls } = fakeInvoke([
    { data: presented(), error: null },
    async () => { await gate; return { data: decided(completed), error: null }; },
    { data: null, error: httpError(409, 'conflict') },
  ]);
  const card = renderCard(contract.parseOptionCDelivery(delivery()), contract.createOptionCClient(invoke, opId));
  let tree = card.render();
  press(tree, 'elise-option-c-review-open');
  await settle();
  tree = card.render();
  const approve = byTestId(tree, 'elise-option-c-approve')[0].props.onPress;
  approve();
  approve(); // same stale handler, before any re-render
  byTestId(tree, 'elise-option-c-reject')[0].props.onPress();
  release();
  await settle();
  tree = card.render();
  assert.equal(calls.filter((c) => c.body.action === 'decide').length, 1);
  assert.equal(notices(tree, 'elise-option-c-saved').length, 1);
});

test('card: a stored card whose proposal has lapsed offers no review and does no I/O', () => {
  const card = renderCard(
    contract.parseOptionCDelivery(delivery({ expiresAt: Date.now() - 11 * 60_000 })),
    contract.createOptionCClient(async () => { throw new Error('no I/O'); }, opId),
  );
  const tree = card.render();
  assert.equal(notices(tree, 'elise-option-c-expired').length, 1);
  assert.match(notices(tree, 'elise-option-c-expired')[0].props.body, /Nothing was saved/);
  assert.equal(byTestId(tree, 'elise-option-c-review-open').length, 0);
});

test('card: a just-lapsed card (device clock skew) still offers review; the server decides', () => {
  const card = renderCard(
    contract.parseOptionCDelivery(delivery({ expiresAt: Date.now() - 60_000 })),
    contract.createOptionCClient(async () => { throw new Error('no I/O'); }, opId),
  );
  const tree = card.render();
  assert.ok(byTestId(tree, 'elise-option-c-review-open').length >= 1);
  assert.equal(notices(tree, 'elise-option-c-expired').length, 0);
});
