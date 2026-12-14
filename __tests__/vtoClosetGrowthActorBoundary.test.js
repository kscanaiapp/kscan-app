'use strict';

// Closet Growth lifecycle through
// the REAL contexts/AuthSessionContext.tsx actor-boundary lifecycle: the real
// actorContext / actorScope / vtoClosetGrowth modules run; only unrelated
// reset targets and the Supabase client are synthetic.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRenderer, runModule, settle } = require('./helpers/componentRenderer');

function world() {
  const actorContext = runModule('services/actorContext.js', {}, { jsx: false });
  const actorScope = runModule('services/actorScope.ts', { './actorContext': actorContext }, { jsx: false });
  const growth = runModule('services/vto/vtoClosetGrowth.ts', {}, { jsx: false });
  const r = createRenderer();
  let authCb = null;
  const noop = () => {};
  const anoop = async () => {};
  const supabase = {
    auth: {
      onAuthStateChange: (cb) => { authCb = cb; return { data: { subscription: { unsubscribe: noop } } }; },
      getSession: async () => ({ data: { session: null }, error: null }),
      startAutoRefresh: anoop, stopAutoRefresh: anoop, signOut: async () => ({ error: null }),
    },
  };
  const rn = { AppState: { currentState: 'active', addEventListener: () => ({ remove: noop }) } };
  const mod = runModule('contexts/AuthSessionContext.tsx', {
    ...r.runtimeModules,
    'react-native': rn,
    '../services/supabaseClient': {
      clearPersistedAuthSessions: anoop, hasPendingAuthSessionRecovery: () => false, supabase,
      takeAuthBootstrapStorageError: () => null,
    },
    '../services/authConfig': { AUTH_CALLBACK_URL: 'x' },
    '../services/authCallbackOrigin': { beginAuthCallbackRequest: anoop },
    '../services/routingGuard': require('../services/routingGuard.js'),
    '../services/style-chat/styleMemoryCache': { invalidateAllMemoryCache: noop },
    '../services/style-chat/styleChatAttachmentStore': { resetAttachmentStore: noop },
    '../services/style-chat/styleChatDraftPersistence': { clearStyleChatDrafts: anoop },
    '../services/style-chat/eliseVisualContextStore': { resetVisualContextStore: () => [] },
    '../services/privacyImageUpload': { cleanupSanitizedImage: anoop },
    '../services/vto/vtoRequestStore': { resetVtoAtActorBoundary: noop },
    '../services/vto/vtoStudioSessionStore': { resetVtoStudioSession: noop },
    '../services/vto/vtoClosetGrowth': growth,
    '../services/style-chat/eliseProductStylingHandoff': { resetEliseVto21PendingContext: noop },
    '../services/authSessionBootstrap': runModule('services/authSessionBootstrap.ts', {}, { jsx: false }),
    '../services/authLifecycleTrace': { traceAuthLifecycle: noop },
    '../src/utils/errorLogger': { logError: noop },
    '../services/avatarSpeech': { stopAvatarSpeechPlayback: anoop },
    '../stores/stylistIdentityStore': { resetStylistIdentityStore: noop },
    '../stores/stylistVoicePreferenceStore': { resetStylistVoicePreferenceState: noop },
    '../services/style-chat/styleChatHandoffContext': { clearStyleChatHandoffContext: noop },
    '../services/style-chat/styleChatGreeting': { resetStyleChatGreetingState: noop },
    '../services/actorContext': actorContext,
    '../services/weather/todayWeatherStore': { clearTodayWeather: anoop },
    '../services/kplus/kplusEntitlementStore': { refreshKPlusEntitlement: anoop, resetKPlusEntitlementCache: noop },
    '../services/kplus/kplusCommerceService': { loadKPlusOfferings: anoop, resetKPlusCommerce: noop },
    '../services/watchlist/pushRegistration': { claimDeviceForCurrentActor: anoop, revokeWatchAlertsForThisDevice: async () => ({ ok: true }) },
    '../services/packing/packingPlanStore': { resetPackingPlanState: noop },
    '../services/userFirstName': { buildSignupNameMetadata: () => ({}) },
  });
  const element = { type: mod.AuthSessionProvider, props: { children: null }, key: null };
  r.render(element);
  const session = (id) => ({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id } });
  return {
    actorScope, growth,
    async emit(event, userId) { authCb(event, userId ? session(userId) : null); r.render(element); await settle(); },
  };
}

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

test('A departs for Closet intake, account switches to B through the REAL actor boundary', async () => {
  const w = world();
  w.growth.__resetVtoClosetGrowthForTests();
  await w.emit('SIGNED_IN', A);
  const aKey = w.actorScope.currentActorScopeKey();
  // A presses a growth action (exactly what VtoClosetGrowthPrompt does).
  w.growth.markVtoClosetGrowthDeparture(aKey);
  await w.emit('SIGNED_OUT', null);
  await w.emit('SIGNED_IN', B);
  const bKey = w.actorScope.currentActorScopeKey();
  assert.notEqual(aKey, bKey);
  // Probe: is A's departure still pending? A late growth-route intake
  // completion consumes it. 'ignored' == cleared by the boundary.
  const late = w.growth.recordVtoClosetGrowthIntake('committed');
  const after = w.growth.getVtoClosetAvailability();
  assert.equal(w.growth.vtoClosetAvailabilityEpochFor(after, bKey), 0, 'B never refreshes');
  // Switching back to A: can it revive?
  await w.emit('SIGNED_OUT', null);
  await w.emit('SIGNED_IN', A);
  const a2Key = w.actorScope.currentActorScopeKey();
  assert.equal(w.growth.vtoClosetAvailabilityEpochFor(w.growth.getVtoClosetAvailability(), a2Key), 0, 'A (new epoch) is not revived');
  // §42 assertion: the pending departure must be cleared by the actor boundary.
  assert.equal(late, 'ignored', 'DEF-H1: A\'s pending departure survived the actor boundary');
});

test('Direct switch drops the old departure', async () => {
  const w = world();
  w.growth.__resetVtoClosetGrowthForTests();
  await w.emit('SIGNED_IN', A);
  w.growth.markVtoClosetGrowthDeparture(w.actorScope.currentActorScopeKey());
  await w.emit('SIGNED_IN', B); // direct A -> B (no sign-out event between)
  const bKey = w.actorScope.currentActorScopeKey();
  const late = w.growth.recordVtoClosetGrowthIntake('committed');
  assert.equal(late, 'ignored', 'DEF-H1: departure survived a direct A->B switch');
});

test('control: same-account growth intake still refreshes; failure/review/cancel never does', async () => {
  const w = world();
  w.growth.__resetVtoClosetGrowthForTests();
  await w.emit('SIGNED_IN', A);
  const key = w.actorScope.currentActorScopeKey();
  w.growth.markVtoClosetGrowthDeparture(key);
  assert.equal(w.growth.recordVtoClosetGrowthIntake('committed'), 'refreshed');
  assert.equal(w.growth.vtoClosetAvailabilityEpochFor(w.growth.getVtoClosetAvailability(), key), 1);
  w.growth.markVtoClosetGrowthDeparture(key);
  assert.equal(w.growth.recordVtoClosetGrowthIntake('review'), 'pending_review');
  assert.equal(w.growth.getVtoClosetAvailability().epoch, 1, 'review queue claims no refresh');
  // Cancelled / failed: the intake reports nothing; a later report without a departure is ignored.
  assert.equal(w.growth.recordVtoClosetGrowthIntake('committed'), 'ignored');
  // A TOKEN_REFRESHED for the same actor is not an actor boundary: a pending departure survives it.
  w.growth.markVtoClosetGrowthDeparture(key);
  await w.emit('TOKEN_REFRESHED', A);
  assert.equal(w.actorScope.currentActorScopeKey(), key, 'same actor, same epoch');
  assert.equal(w.growth.recordVtoClosetGrowthIntake('committed'), 'refreshed');
});

test('late completion and cleanup cannot consume a new departure', async () => {
  const w = world();
  const g = w.growth;
  await w.emit('SIGNED_IN', A);
  g.markVtoClosetGrowthDeparture(w.actorScope.currentActorScopeKey());
  const old = g.currentGrowthDepartureId();
  await w.emit('SIGNED_IN', B);
  assert.equal(g.currentGrowthDepartureId(), null);
  const key = w.actorScope.currentActorScopeKey();
  g.markVtoClosetGrowthDeparture(key);
  const current = g.currentGrowthDepartureId();
  g.clearVtoClosetGrowthDeparture(old);
  assert.equal(g.recordVtoClosetGrowthIntake('committed', Date.now(), old), 'ignored');
  assert.equal(g.recordVtoClosetGrowthIntake('committed', Date.now(), current), 'refreshed');
  assert.equal(g.vtoClosetAvailabilityEpochFor(g.getVtoClosetAvailability(), key), 1);
  g.markVtoClosetGrowthDeparture(key);
  const cancelled = g.currentGrowthDepartureId();
  g.clearVtoClosetGrowthDeparture(cancelled);
  assert.equal(g.recordVtoClosetGrowthIntake('committed', Date.now(), cancelled), 'ignored');
});
