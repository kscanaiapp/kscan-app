/**
 * "See It On You" -- the VTO Alpha experience.
 *
 * Built on the existing luxury design system rather than a VTO-specific one:
 * LuxuryButton, InlineNotice, the LUXURY tokens, MODAL_MAX_WIDTH, the shared
 * haptics, and useReducedMotion. VTO gets no bespoke motion infrastructure.
 *
 * The flow is guidance -> selection -> review -> generating -> result, and it
 * is deliberately short. The one thing that earns real screen area is the
 * result, because the whole point is to reduce uncertainty about how an item
 * would look -- everything before it is overhead.
 *
 * The one step that is not optional is consent. The photo is sent to an
 * external AI service, so the first "Try it on" (and any retry, until the
 * customer has said yes) shows a disclosure INSIDE this sheet before anything
 * is transmitted. See VtoConsentStep and services/vto/vtoConsent.ts.
 *
 * The output is always labelled as an AI visualization, and it never claims
 * anything about fit or size.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  AppState,
  Animated,
  Image,
  Modal,
  PanResponder,
  Pressable,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { InlineNotice, PrimaryButton, SecondaryButton, TertiaryButton } from '../luxury';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { MODAL_MAX_WIDTH } from '../../services/responsiveLayout';
import { selectionTick, successPulse, warningPulse } from '../../services/haptics';
import { openExternalUrl } from '../../services/openExternalUrl';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useVirtualTryOn } from '../../hooks/useVirtualTryOn';
import { useVtoSheetOutfit } from '../../hooks/useVtoOutfit';
import { VtoOutfitTray } from './VtoOutfitTray';
import { emitVtoEvent } from '../../services/vto/vtoTelemetry';
import {
  formatVtoRetryGuidance,
  VTO_DECISION_COPY,
  vtoFailureOffersRetry,
  vtoResultBelongsToProduct,
  vtoRetryCooldownMs,
} from '../../services/vto/vtoDecisionLoop';
import { emitKPlusEvent } from '../../services/kplus/kplusTelemetry';
import {
  resolveVtoProgress,
  VTO_PROGRESS_STAGES,
} from '../../services/vto/vtoProgressStages';
import {
  grantVtoConsent,
  hasVtoConsent,
  loadVtoConsent,
  VTO_CONSENT_COPY,
} from '../../services/vto/vtoConsent';
import { VtoReportResult } from './VtoReportResult';
import { VtoSaveToDressingRoom } from './VtoSaveToDressingRoom';
import { VtoSilhouetteGuide } from './VtoSilhouetteGuide';
import { VtoConsentStep } from './VtoConsentStep';
import { VtoLiveErrorBoundary } from './VtoLiveErrorBoundary';
import { VtoLivePanel } from './VtoLivePanel';
import { VtoModeSelector, type VtoSurfaceMode } from './VtoModeSelector';
import { useVtoLiveSession } from '../../hooks/useVtoLiveSession';
import { evaluateLiveGarmentEligibility } from '../../services/vto/vtoLiveGarment';
import {
  defaultVtoMode,
  shouldOfferModeChoice,
  type VtoCapability,
} from '../../services/vto/vtoLiveCapability';
import type { VtoGarmentInput, VtoInlineGarmentLoader, VtoOrigin } from '../../types/vto';
import { VTO_PHOTO_QUALITY_COPY } from '../../services/vto/vtoPhotoQuality';

export interface VirtualTryOnSheetProps {
  visible: boolean;
  onClose: () => void;
  garment: VtoGarmentInput;
  garmentTitle: string;
  origin: VtoOrigin;
  /** VTO 2.1: a bottom already chosen on another surface (validated by the hook). */
  initialOutfitBottom?: VtoGarmentInput | null;
  /** Opens the retailer page. Commerce keeps owning where "Shop" goes. */
  onShop?: () => void;
  /** Opens Commerce's existing watch surface. VTO never owns watch state. */
  onWatch?: () => void;
  /**
   * Collapses the sheet while a generation runs. Supplying this is what makes
   * the surface minimizable. The owner MUST keep this component mounted while
   * collapsed -- unmounting calls leaveVtoSurface and tears the running
   * generation down, which is the whole thing minimize exists to avoid.
   */
  onMinimize?: () => void;
  /**
   * Retailer size-guide page for this product, when Commerce has one.
   * PRESENTATION ONLY -- deliberately not a field on VtoGarmentInput, which is
   * the provider-facing contract and is parity-checked against the Edge
   * Function. A try-on must never become a sizing input.
   */
  sizeGuideUrl?: string | null;
  devScenario?: string;
  /**
   * Reads a user-supplied (device-local) garment's bytes at generation time.
   * Passed straight through to the request lifecycle; the sheet never calls
   * it, so opening, closing or re-rendering this surface reads nothing.
   */
  loadInlineGarment?: VtoInlineGarmentLoader;
  /**
   * The capability router's answer for this garment.
   *
   * OPTIONAL, AND ITS ABSENCE IS THE EXISTING BEHAVIOUR. When it is missing --
   * or when it says anything other than "both modes are available" -- this
   * sheet renders precisely the AI Photo experience it rendered before Live
   * existed: no mode selector, no Live panel, no camera permission, no extra
   * chrome. Live is not a state this sheet degrades into; it is a state it
   * only enters when the router affirmatively says so.
   *
   * It is a prop rather than a hook call because TryItOnEntry has already
   * resolved availability for this same garment, and asking twice would mean
   * two answers that could disagree.
   */
  capability?: VtoCapability;
  testID?: string;
}

const PHOTO_GUIDANCE = [
  'Use a clear, front-facing photo of yourself.',
  'Make sure the area the item would cover is visible.',
];

/** How often the elapsed clock is re-read while generating. The stage model
 *  is coarse (seconds, not frames), so 1s is ample and cheap. */
const PROGRESS_TICK_MS = 1_000;

/** Shown under every result. VTO visualizes; it never predicts fit, so the
 *  disclaimer sends people to the retailer's own sizing information rather
 *  than implying the picture answers that question. */
const DISCLAIMER_LEAD = 'AI-generated visualization for inspiration only. Check the ';
const DISCLAIMER_LINK = 'size guide';
const DISCLAIMER_TAIL = ' for your exact fit.';

const SIZE_GUIDE_UNAVAILABLE =
  'This size guide could not be opened right now.';

/** Downward drag (px) past which the grabber collapses the sheet. */
const MINIMIZE_SWIPE_THRESHOLD = 60;

/** Which action the consent step is holding until the customer says yes. */
type VtoConsentPending = null | 'generate' | 'retry';

export function VirtualTryOnSheet({
  visible,
  onClose,
  garment,
  garmentTitle,
  origin,
  initialOutfitBottom = null,
  onShop,
  onWatch,
  onMinimize,
  sizeGuideUrl,
  devScenario,
  loadInlineGarment,
  capability,
  testID,
}: VirtualTryOnSheetProps) {
  // VTO 2.0 outfit: inert (no reads, outfitBottom undefined, nothing rendered)
  // unless the build flag AND the remote outfit row are both on.
  const outfit = useVtoSheetOutfit(garment, initialOutfitBottom);
  const review = (message: string, signal: AbortSignal) => new Promise<boolean>((resolve) => {
        if (garment.reviewContext && initialOutfitBottom && outfit.outfitBottom !== initialOutfitBottom) return resolve(false);
        if (signal.aborted || AppState.currentState !== 'active') return resolve(false);
        const finish = (accepted: boolean) => {
          sub.remove();
          signal.removeEventListener('abort', cancelReview);
          resolve(accepted && !signal.aborted);
        };
        const cancelReview = () => finish(false);
        const sub = AppState.addEventListener('change', state => { if (state !== 'active') cancelReview(); });
        signal.addEventListener('abort', cancelReview, { once: true });
        Alert.alert('Review your try-on', message, [
          { text: 'Cancel', style: 'cancel', onPress: cancelReview },
          { text: 'Generate', onPress: () => finish(true) },
        ], { cancelable: true, onDismiss: cancelReview });
      });
  const vto = useVirtualTryOn({ review, garment, origin, devScenario, loadInlineGarment, outfitBottom: outfit.outfitBottom });
  const reducedMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const [elapsedMs, setElapsedMs] = useState(0);
  const [showOriginal, setShowOriginal] = useState(false);
  const [retryCoolingDown, setRetryCoolingDown] = useState(false);
  const pulse = useRef(new Animated.Value(0.55)).current;

  // ── Third-party AI consent ─────────────────────────────────────────────────
  // The photo leaves the device for an external AI service, so the first
  // "Try it on" (and any retry) asks before it sends. `consentStep` holds the
  // action the customer asked for while the disclosure is on screen; it runs
  // only after Continue has PERSISTED the choice, and Cancel drops it -- nothing
  // is transmitted and nothing counts against the daily try-on limit.
  const [consentStep, setConsentStep] = useState<VtoConsentPending>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  // A save that is still in flight when the customer cancels, removes the photo,
  // or closes the sheet must not go on to start a generation. Every one of those
  // bumps the token; the save checks it when it resolves.
  const consentTokenRef = useRef(0);
  const consentInFlightRef = useRef(false);

  // ── Live VTO ───────────────────────────────────────────────────────────────
  // Everything below is inert unless the router affirmatively offers Live.
  // `liveOffered` false -- the case on every build today -- means the rest of
  // this component behaves exactly as it did before Live existed.
  const liveOffered = capability ? shouldOfferModeChoice(capability) : false;
  const [mode, setMode] = useState<VtoSurfaceMode>(() =>
    capability ? defaultVtoMode(capability) : 'ai_photo',
  );
  const [liveCrashed, setLiveCrashed] = useState(false);

  // If the capability answer changes under us (a garment swap, a kill switch
  // arriving) and Live stops being on offer, the surface returns to AI Photo
  // rather than sitting on a mode that no longer exists.
  useEffect(() => {
    if (!liveOffered && mode !== 'ai_photo') setMode('ai_photo');
  }, [liveOffered, mode]);

  const liveDescriptor = useMemo(() => {
    if (!liveOffered) return null;
    const eligibility = evaluateLiveGarmentEligibility({ garment });
    return eligibility.eligible ? eligibility.descriptor : null;
  }, [liveOffered, garment]);

  // Called unconditionally to satisfy the rules of hooks. With a null
  // descriptor it starts nothing, subscribes to nothing, and never loads the
  // native module or the camera.
  const liveVisible = liveOffered && mode === 'live' && !liveCrashed;
  const aiPhotoVisible = !liveVisible;
  const live = useVtoLiveSession({
    active: visible && liveVisible,
    descriptor: liveDescriptor,
    // The clean person frame joins the ORDINARY generative flow here: same
    // store, same client, same Edge Function, same governance. The visible
    // surface switches to the generative view while the Live session stays
    // alive behind it, so a completed or failed generation can return to Live.
    onPhotorealPerson: (person) => {
      // A clean frame enters the ordinary Photo review. Its existing Generate
      // action owns consent, billing and quota; Live never auto-submits it.
      vto.adoptPerson(person);
      setMode('ai_photo');
    },
  });

  // NOTHING INVISIBLE MAY HOLD THE CAMERA.
  //
  // Three ways the Live surface can stop being on screen while its runtime is
  // still alive, and all three have to tear it down:
  //
  //   1. The sheet was MINIMIZED. It stays mounted on purpose -- unmounting
  //      would kill the generation the pill is reporting on -- so a Live
  //      session started earlier would otherwise keep running behind a
  //      collapsed surface.
  //   2. Live stopped being OFFERED mid-session: the operator kill switch
  //      flipped, the actor's entitlement lapsed, or the garment changed to one
  //      Live cannot render. The panel unmounts as soon as `liveOffered` goes
  //      false, and without this the runtime would outlive the decision that
  //      withdrew it.
  //   3. The Live panel CRASHED and the boundary fell back to AI Photo.
  //   4. The customer SWITCHED to AI Photo. This used to be deliberately left
  //      out, so a Photoreal generation could leave the session alive for a
  //      return to Live. That held while no native view existed. The native
  //      view is now owned by the Live panel (VtoLiveNativeView) and detaches
  //      with it, taking the session with it; and a native pause stops the
  //      producer loop but NOT the camera, so a "kept alive" session behind the
  //      AI Photo screen would hold the camera invisibly. The Photoreal handoff
  //      has already captured and sanitized its person frame before the mode
  //      changes, so nothing it needs is lost.
  //
  // Tearing down rather than pausing, because this is a privacy question and
  // not a battery one. Re-entering Live costs one tap.

  const liveSurfaceWithdrawn = !visible || !liveVisible;
  useEffect(() => {
    if (liveSurfaceWithdrawn) live.exitLive();
  }, [liveSurfaceWithdrawn, live]);

  const handleSelectMode = useCallback((next: VtoSurfaceMode) => {
    setMode(next);
    emitVtoEvent('vto_mode_selected', { origin, mode: next });
  }, [origin]);

  // A Live render exception costs Live and nothing else -- see
  // components/vto/VtoLiveErrorBoundary.tsx.
  const handleLiveCrash = useCallback(() => {
    setLiveCrashed(true);
    setMode('ai_photo');
  }, []);

  const isGenerating = vto.status === 'preparing' || vto.status === 'generating'
    || vto.status === 'validating_result';

  // ── Third-party AI consent: the gate ───────────────────────────────────────
  // The disclosure is on screen only while a photo is chosen and nothing is
  // running -- the same states the review block and the action row use. The one
  // extra state is a RETRY asked for from the result screen: if consent is not
  // visible by then, the step must open there rather than vanish and leave
  // "Try again" as a button that does nothing.
  const consentOpen = consentStep !== null && aiPhotoVisible && !!vto.person
    && !isGenerating && (vto.status !== 'success' || consentStep === 'retry');

  // Warm the consent answer from device storage as soon as the sheet is shown,
  // so the tap that starts a try-on can check it synchronously.
  useEffect(() => {
    if (!visible) return;
    void loadVtoConsent();
  }, [visible]);

  const dismissConsentStep = useCallback(() => {
    consentTokenRef.current += 1;
    setConsentStep(null);
    setConsentError(null);
  }, []);

  // The disclosure follows the state it belongs to: if the photo is removed, a
  // generation starts, or a result arrives while it is open, it goes away and
  // takes its pending action with it.
  useEffect(() => {
    if (consentStep !== null && !consentOpen) dismissConsentStep();
  }, [consentStep, consentOpen, dismissConsentStep]);

  // Closing the sheet voids a save that is still in flight.
  useEffect(() => {
    return () => {
      consentTokenRef.current += 1;
    };
  }, []);

  // THE GATE. Every "Try it on" and "Try again" goes through one of these two.
  // Nothing else in this sheet may call vto.generate or vto.retry directly; the
  // single exception is the pinned Live handoff above, which the store backstop
  // covers. The consent check is a SYNCHRONOUS read on purpose: Continue persists
  // the choice and the very next line must already see it, which React state
  // cannot promise.
  const requestGenerate = useCallback(() => {
    if (hasVtoConsent()) {
      vto.generate();
      return;
    }
    setConsentError(null);
    setConsentStep('generate');
  }, [vto]);

  const requestRetry = useCallback(() => {
    if (hasVtoConsent()) {
      vto.retry();
      return;
    }
    setConsentError(null);
    setConsentStep('retry');
  }, [vto]);

  const handleConsentContinue = useCallback(async () => {
    const pending = consentStep;
    if (pending === null || consentInFlightRef.current) return;
    consentInFlightRef.current = true;
    const token = consentTokenRef.current + 1;
    consentTokenRef.current = token;
    setConsentBusy(true);
    setConsentError(null);
    let granted = false;
    try {
      granted = await grantVtoConsent();
    } catch {
      granted = false;
    } finally {
      consentInFlightRef.current = false;
      setConsentBusy(false);
    }
    // Cancelled, dismissed or closed while the choice was being saved. The choice
    // itself is recorded, but nothing may be sent on the strength of a tap the
    // customer has since walked back.
    if (token !== consentTokenRef.current) return;
    if (!granted) {
      setConsentError(VTO_CONSENT_COPY.persistFailure);
      return;
    }
    setConsentStep(null);
    // Back through the gate rather than around it: if the consent were somehow
    // not visible, this re-opens the step instead of sending.
    if (pending === 'retry') requestRetry();
    else requestGenerate();
  }, [consentStep, requestGenerate, requestRetry]);

  const handleConsentCancel = useCallback(() => {
    if (consentInFlightRef.current) return;
    dismissConsentStep();
  }, [dismissConsentStep]);

  // Once per opened sheet. `visible` also goes false/true when the surface is
  // minimized and restored, and a restore is not a new impression.
  const impressionRef = useRef(false);
  useEffect(() => {
    if (!visible || impressionRef.current) return;
    impressionRef.current = true;
    emitVtoEvent('vto_entry_impression', { origin });
  }, [visible, origin]);

  // One clock for the whole preparing -> generating -> validating_result span,
  // started when that span begins. The stage model consumes it; it is never
  // used to decide that the generation FINISHED.
  useEffect(() => {
    if (!isGenerating) {
      setElapsedMs(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedMs(0);
    const timer = setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, PROGRESS_TICK_MS);
    return () => clearInterval(timer);
  }, [isGenerating]);

  useEffect(() => {
    if (!isGenerating || reducedMotion) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.55, duration: 900, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [isGenerating, reducedMotion, pulse]);

  useEffect(() => {
    if (vto.status === 'success') successPulse();
    if (vto.status === 'failed') warningPulse();
  }, [vto.status]);

  // Section 22: VTO generation is a real, deterministic K+ feature operation.
  // Instrumentation only, edge-triggered off the existing status machine so a
  // re-render on the same status never re-fires either event -- reachable
  // only through the K+ gate (useVtoAvailability requires the entitlement),
  // so entitlement_state is always 'active' here.
  const vtoStartedRef = useRef(false);
  useEffect(() => {
    if (isGenerating && !vtoStartedRef.current) {
      vtoStartedRef.current = true;
      emitKPlusEvent('kplus_feature_started', {
        source: 'vto',
        feature: 'vto',
        entitlement_state: 'active',
      });
    }
    if (!isGenerating) vtoStartedRef.current = false;
  }, [isGenerating]);

  const vtoCompletedRef = useRef<string | null>(null);
  useEffect(() => {
    if (vto.status === 'success' && vtoCompletedRef.current !== vto.status) {
      vtoCompletedRef.current = vto.status;
      emitKPlusEvent('kplus_feature_completed', {
        source: 'vto',
        feature: 'vto',
        entitlement_state: 'active',
      });
    }
    if (vto.status !== 'success') vtoCompletedRef.current = null;
  }, [vto.status]);

  // A new result replaces whatever the comparison toggle was showing.
  useEffect(() => {
    if (vto.status === 'success') setShowOriginal(false);
  }, [vto.status, vto.result]);

  const resultOnScreen = vtoResultBelongsToProduct(vto, garment);
  const viewedRequestRef = useRef<string | null>(null);
  useEffect(() => {
    if (!resultOnScreen || !vto.result) return;
    if (viewedRequestRef.current === vto.result.requestId) return;
    viewedRequestRef.current = vto.result.requestId;
    emitVtoEvent('vto_result_viewed', { origin });
    void AccessibilityInfo.announceForAccessibility(`Try-on ready for ${garmentTitle}`);
  }, [garmentTitle, origin, resultOnScreen, vto.result]);

  useEffect(() => {
    const cooldownMs = vtoRetryCooldownMs(vto.failure);
    if (cooldownMs <= 0) {
      setRetryCoolingDown(false);
      return;
    }
    setRetryCoolingDown(true);
    const timer = setTimeout(() => setRetryCoolingDown(false), cooldownMs);
    return () => clearTimeout(timer);
  }, [vto.failure]);

  const handleSelectPhoto = useCallback(async () => {
    selectionTick();
    emitVtoEvent('vto_entry_tap', { origin });
    const outcome = await vto.selectPerson();
    // `!== false` rather than truthiness: this project's tsconfig leaves
    // strictNullChecks off, and the explicit comparison is what narrows a
    // discriminated union under it.
    if (outcome.ok !== false) return;
    // No 'permission_denied' branch: the system photo picker needs no
    // media-library permission, so pickVtoPersonInput no longer asks for one
    // and can no longer report one. See services/vto/vtoPersonInput.ts.
    if (outcome.reason === 'invalid_person_input' && outcome.quality) {
      const copy = VTO_PHOTO_QUALITY_COPY[outcome.quality];
      Alert.alert(copy.title, copy.body, [{ text: 'OK' }]);
    } else if (outcome.reason === 'invalid_person_input') {
      Alert.alert('Photo Unavailable', 'That photo could not be prepared. Try another one.', [
        { text: 'OK' },
      ]);
    }
    // 'cancelled' is a no-op: closing the picker is not an error.
  }, [origin, vto]);

  const handleClose = useCallback(() => {
    // Soft close: the session's person photo survives for the next product
    // this actor tries on. leaveVtoSurface also runs on unmount, which this
    // triggers via onClose -- calling it here too just makes the teardown
    // happen before the close animation instead of after.
    emitVtoEvent('vto_exited', { origin });
    vto.dismiss();
    onClose();
  }, [onClose, origin, vto]);

  const handleTryAnother = useCallback(() => {
    selectionTick();
    emitVtoEvent('vto_result_try_another', { origin });
    vto.dismiss();
    onClose();
  }, [onClose, origin, vto]);

  // Collapsing is NOT cancelling and NOT closing. It calls neither dismiss nor
  // leaveVtoSurface: the request lives in the module-scoped store and keeps
  // running while the owner keeps this component mounted.
  const canMinimize = !!onMinimize && isGenerating;

  const handleMinimize = useCallback(() => {
    if (!onMinimize) return;
    selectionTick();
    emitVtoEvent('vto_minimized', { origin });
    onMinimize();
  }, [onMinimize, origin]);

  // Swipe down on the grabber. While a generation runs this collapses; with
  // nothing in flight there is nothing to keep alive, so it closes instead.
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy > 12 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.5,
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy < MINIMIZE_SWIPE_THRESHOLD) return;
          if (canMinimize) {
            handleMinimize();
            return;
          }
          handleClose();
        },
      }),
    [canMinimize, handleMinimize, handleClose],
  );

  const handleRemovePhoto = useCallback(() => {
    selectionTick();
    vto.clearPerson();
  }, [vto]);

  // The URL is retailer-supplied, so it goes through the shared guard
  // (https only, no credentials, no private hosts) rather than Linking direct.
  const handleOpenSizeGuide = useCallback(async () => {
    selectionTick();
    const opened = await openExternalUrl(sizeGuideUrl);
    if (!opened) Alert.alert('Size guide unavailable', SIZE_GUIDE_UNAVAILABLE, [{ text: 'OK' }]);
  }, [sizeGuideUrl]);

  const handleToggleCompare = useCallback(() => {
    selectionTick();
    setShowOriginal((current) => {
      emitVtoEvent('vto_result_compare_toggle', { origin });
      return !current;
    });
  }, [origin]);

  // The stage is derived from the real store status. Elapsed time can add an
  // honest still-working note, but can never advance or complete the request.
  const progress = resolveVtoProgress({ status: vto.status, elapsedMs });

  const comparisonAvailable = useMemo(
    () => resultOnScreen && !!vto.person?.sanitizedUri && !!vto.result,
    [resultOnScreen, vto.person, vto.result],
  );

  const displayUri = resultOnScreen
    ? showOriginal && vto.person
      ? vto.person.sanitizedUri
      : vto.result?.dataUri ?? null
    : null;
  const retryGuidance = formatVtoRetryGuidance(vto.failure?.retryAfterSeconds);

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reducedMotion ? 'none' : 'slide'}
      onRequestClose={handleClose}
      testID={testID ?? 'vto-sheet'}
    >
      <View style={styles.backdrop}>
        {/* Android draws every Modal edge-to-edge (React Native 0.81 forces
            navigationBarTranslucent), so this bottom-anchored sheet reaches
            under the navigation bar. Clear it there (B34-AND-UI-001). */}
        <View
          style={[
            styles.sheet,
            Platform.OS === 'android' && { paddingBottom: SPACING.lg + insets.bottom },
          ]}
        >
          {/* Drag affordance. The gesture is a convenience only -- the
              Minimize and Close buttons carry the same actions for anyone
              who cannot perform a swipe. */}
          <View
            {...panResponder.panHandlers}
            style={styles.grabberArea}
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            testID="vto-grabber"
          >
            <View style={styles.grabber} />
          </View>
          <View style={styles.header}>
            <Text style={styles.eyebrow}>SEE IT ON YOU</Text>
            <Text style={styles.title} numberOfLines={2}>
              {garmentTitle}
            </Text>
          </View>

          <ScrollView
            contentContainerStyle={styles.body}
            showsVerticalScrollIndicator={false}
          >
            {/* Rendered only when BOTH modes genuinely work. There is no
                disabled Live tab and no "coming soon" state: when Live is
                unavailable this is simply absent. */}
            {liveOffered ? (
              <VtoModeSelector mode={mode} onChange={handleSelectMode} />
            ) : null}

            {liveVisible ? (
              <VtoLiveErrorBoundary
                onFallback={handleLiveCrash}
                fallback={
                  <InlineNotice
                    variant="error"
                    title="Live isn’t available"
                    body="You can still create an AI photo below."
                    testID="vto-live-boundary-fallback"
                    style={styles.notice}
                  />
                }
              >
                <VtoLivePanel
                  session={live.session}
                  garmentTitle={garmentTitle}
                  garmentImageUrl={garment.imageUrl}
                  garmentBrand={garment.brand}
                  paused={live.paused}
                  onTogglePause={live.togglePause}
                  onRestart={() => { void live.restart(); }}
                  onReturnToShopping={handleClose}
                  entered={live.entered}
                  photorealFailure={live.photorealFailure}
                  previewUri={live.previewUri}
                  photorealPending={live.photorealPending}
                  onEnter={() => {
                    void live.enterLive();
                  }}
                  onClose={() => {
                    live.exitLive();
                    setMode('ai_photo');
                  }}
                  onSwitchToAiPhoto={() => setMode('ai_photo')}
                  onRequestPhotoreal={() => {
                    void live.requestPhotoreal();
                  }}
                  onCapturePreview={() => {
                    void live.capturePreview();
                  }}
                  onDismissPhotorealFailure={live.dismissPhotorealFailure}
                />
              </VtoLiveErrorBoundary>
            ) : null}

            {aiPhotoVisible ? (
              <>
            {/* The disclosure comes first in the body, so a customer who taps
                "Try it on" sees it without scrolling. It is a block in this
                ScrollView -- never a second Modal (see VtoConsentStep). */}
            {consentOpen ? <VtoConsentStep error={consentError} /> : null}

            {resultOnScreen && displayUri ? (
              <View style={styles.resultBlock}>
                {/* Above the picture on purpose (VAL-11): the picture is taller than
                    the visible area, so a label under it was cut off. */}
                <Text style={styles.aiLabel} testID="vto-ai-label">
                  AI VISUALIZATION — NOT A PHOTO, AND NOT A FIT PREDICTION
                </Text>
                <Image
                  source={{ uri: displayUri }}
                  style={styles.resultImage}
                  resizeMode="contain"
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={
                    showOriginal
                      ? 'Your original photo'
                      : `AI visualization of ${garmentTitle} on your photo`
                  }
                  testID="vto-result-image"
                />
                {vto.result?.reviewed && <Text style={styles.disclaimer}>
                  Check colors, details and the pieces you wanted to keep. Change your selection if needed.
                </Text>}
                {/* Sizing is the single most common misreading of a try-on:
                    the picture shows how a piece might look, never whether it
                    fits. The link is rendered only when Commerce actually
                    supplied a size guide; otherwise the same sentence reads
                    as plain text rather than a dead link. */}
                <Text style={styles.disclaimer} testID="vto-size-disclaimer">
                  {DISCLAIMER_LEAD}
                  {sizeGuideUrl ? (
                    <Text
                      style={styles.disclaimerLink}
                      onPress={() => {
                        void handleOpenSizeGuide();
                      }}
                      accessibilityRole="link"
                      accessibilityHint="Opens the retailer size guide"
                      testID="vto-size-guide-link"
                    >
                      {DISCLAIMER_LINK}
                    </Text>
                  ) : (
                    DISCLAIMER_LINK
                  )}
                  {DISCLAIMER_TAIL}
                </Text>
                {/* The ONE durable path out of a session-scoped result, and
                    only on an explicit tap. Quarantined in its own component
                    so this sheet keeps zero persistence imports. */}
                <VtoSaveToDressingRoom
                  dataUri={vto.result?.dataUri ?? null}
                  requestId={vto.result?.requestId ?? null}
                  category={garment.category}
                  brand={garment.brand}
                  productRef={garment.productRef}
                  origin={origin}
                  onLeaveForDressingRoom={handleClose}
                />
                <VtoReportResult requestId={vto.result?.requestId ?? null} />
                {comparisonAvailable ? (
                  <Pressable
                    onPress={handleToggleCompare}
                    accessibilityRole="button"
                    accessibilityLabel={showOriginal ? 'Show the try-on' : 'Show your original photo'}
                    style={styles.compareToggle}
                    testID="vto-compare-toggle"
                  >
                    <Text style={styles.compareText}>
                      {showOriginal ? 'SHOW TRY-ON' : 'SHOW ORIGINAL'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {progress.running ? (
              <View
                style={styles.generatingBlock}
                accessible
                accessibilityRole="progressbar"
                accessibilityLabel={`Step ${progress.index + 1} of ${progress.total}: ${progress.stage.label}`}
                accessibilityLiveRegion="polite"
                testID="vto-generating"
              >
                <Animated.View style={[styles.pulse, { opacity: pulse }]} />
                <ActivityIndicator size="large" color={LUXURY.colors.plum} />
                <Text style={styles.generatingText}>{progress.stage.label}</Text>
                {/* Named steps rather than a percentage: the provider reports no
                    progress fraction, so a number would be invented. */}
                <View style={styles.stepRow} accessible={false} importantForAccessibility="no">
                  {VTO_PROGRESS_STAGES.map((stage, index) => (
                    <View
                      key={stage.key}
                      style={[
                        styles.stepDot,
                        index <= progress.index ? styles.stepDotReached : null,
                      ]}
                    />
                  ))}
                </View>
                <Text style={styles.stepCount}>
                  {`STEP ${progress.index + 1} OF ${progress.total}`}
                </Text>
                {progress.stillWorking ? (
                  <Text style={styles.stillWorking} testID="vto-still-working">
                    {canMinimize
                      ? VTO_DECISION_COPY.stillWorking
                      : VTO_DECISION_COPY.stillWorkingNoMinimize}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {vto.status === 'failed' && vto.failure ? (
              <InlineNotice
                variant="error"
                title="Try-on didn't finish"
                body={[vto.failure.message, retryGuidance].filter(Boolean).join(' ')}
                accessibilityRole="alert"
                testID="vto-failure-notice"
                style={styles.notice}
              />
            ) : null}

            {vto.status === 'cancelled' ? (
              <InlineNotice
                variant="info"
                title="Cancelled"
                body="Nothing was saved. You can start again whenever you like."
                testID="vto-cancelled-notice"
                style={styles.notice}
              />
            ) : null}

            {!vto.person && !isGenerating && vto.status !== 'success' ? (
              <View style={styles.guidanceBlock}>
                {/* Framing guide: a drawing, not a detector. It runs no pose
                    estimation and never grades or refuses a photo -- it only
                    shows the shape a good try-on photo fills, at the one
                    moment that is still cheap to influence. */}
                <VtoSilhouetteGuide />
                {PHOTO_GUIDANCE.map((line) => (
                  <Text key={line} style={styles.guidance}>
                    {line}
                  </Text>
                ))}
                <Text style={styles.privacyNote}>
                  Your photo is stripped of its metadata before it is sent to an external
                  AI service to create this try-on. It is not added to your Closet.
                </Text>
              </View>
            ) : null}

            {vto.person && !isGenerating && vto.status !== 'success' ? (
              <>
                <View style={styles.reviewRow} testID="vto-review">
                  <Image
                    source={{ uri: vto.person.sanitizedUri }}
                    style={styles.reviewThumb}
                    accessibilityLabel="The photo you chose"
                  />
                  {garment.imageUrl ? (
                    <Image
                      source={{ uri: garment.imageUrl }}
                      style={styles.reviewThumb}
                      accessibilityLabel={`${garmentTitle} garment image`}
                    />
                  ) : null}
                </View>
                {/* Reused across products in this session (hooks/useVirtualTryOn.ts) --
                    this is the one explicit way to drop it instead of replacing it. */}
                <Pressable
                  onPress={handleRemovePhoto}
                  accessibilityRole="button"
                  accessibilityLabel="Remove this photo"
                  style={styles.removePhotoLink}
                  testID="vto-remove-photo"
                >
                  <Text style={styles.removePhotoText}>REMOVE PHOTO</Text>
                </Pressable>
              </>
            ) : null}
              </>
            ) : null}
          </ScrollView>

          <View style={styles.actions}>
            {/* The Live panel carries its own controls, so the generative
                action row is rendered only for the AI Photo view. Close stays
                below for both, as the one way out of the sheet. */}
            {aiPhotoVisible ? (
              <>
            {consentOpen ? (
              <>
                <PrimaryButton
                  title={VTO_CONSENT_COPY.continueLabel}
                  accessibilityLabel={VTO_CONSENT_COPY.continueA11yLabel}
                  onPress={handleConsentContinue}
                  loading={consentBusy}
                  testID="vto-consent-continue"
                />
                <SecondaryButton
                  title={VTO_CONSENT_COPY.cancelLabel}
                  onPress={handleConsentCancel}
                  disabled={consentBusy}
                  testID="vto-consent-cancel"
                />
              </>
            ) : isGenerating ? (
              <>
                {canMinimize ? (
                  <SecondaryButton
                    title="Minimize"
                    onPress={handleMinimize}
                    testID="vto-minimize"
                  />
                ) : null}
                <SecondaryButton title="Cancel" onPress={vto.cancel} testID="vto-cancel" />
              </>
            ) : resultOnScreen ? (
              <>
                {onShop ? (
                  <PrimaryButton
                    title="Shop this piece"
                    onPress={() => {
                      selectionTick();
                      emitVtoEvent('vto_result_shop', { origin });
                      onShop();
                    }}
                    testID="vto-shop"
                  />
                ) : (
                  <Text style={styles.shopUnavailable} testID="vto-shop-unavailable">
                    {VTO_DECISION_COPY.shopUnavailable}
                  </Text>
                )}
                {onWatch ? (
                  <SecondaryButton
                    title="Watch this piece"
                    onPress={() => {
                      selectionTick();
                      emitVtoEvent('vto_result_watch', { origin });
                      onWatch();
                    }}
                    testID="vto-watch"
                  />
                ) : null}
                <TertiaryButton
                  title="Try again"
                  onPress={requestRetry}
                  accessibilityHint={VTO_DECISION_COPY.tryAgainHint}
                  testID="vto-retry"
                />
                <TertiaryButton
                  title={VTO_DECISION_COPY.tryAnother}
                  accessibilityHint={VTO_DECISION_COPY.tryAnotherHint}
                  onPress={handleTryAnother}
                  testID="vto-try-another"
                />
              </>
            ) : vto.status === 'success' ? null : vto.person ? (
              <>
                {outfit.trayEnabled ? (
                  <VtoOutfitTray
                    selection={outfit.selection}
                    primaryTitle={garmentTitle}
                    candidates={outfit.candidates}
                    candidatesLoading={outfit.candidatesLoading}
                    resolvingId={outfit.resolvingId}
                    notice={outfit.notice}
                    disabled={vto.isBusy || !!garment.reviewContext}
                    onChooseBottom={outfit.chooseBottom}
                    onRemoveBottom={outfit.removeBottom}
                    testID="vto-outfit-tray"
                  />
                ) : null}
                {vto.status !== 'failed' || vtoFailureOffersRetry(vto.failure) ? (
                  <Text style={styles.privacyNote} testID="vto-whole-photo-notice">
                    Try-on uses the whole garment picture. Other pieces in it may appear in your result.
                  </Text>
                ) : null}
                {vto.status !== 'failed' || vtoFailureOffersRetry(vto.failure) ? (
                  <PrimaryButton
                    title={vto.status === 'failed' ? 'Try again' : 'Try it on'}
                    onPress={vto.status === 'failed' ? requestRetry : requestGenerate}
                    disabled={!vto.canGenerate || retryCoolingDown}
                    testID="vto-generate"
                  />
                ) : null}
                <SecondaryButton
                  title="Choose a different photo"
                  onPress={handleSelectPhoto}
                  testID="vto-change-photo"
                />
              </>
            ) : (
              <PrimaryButton
                title="Choose a photo"
                onPress={handleSelectPhoto}
                testID="vto-choose-photo"
              />
            )}
              </>
            ) : null}
            <TertiaryButton title="Close" onPress={handleClose} testID="vto-close" />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(28, 22, 34, 0.62)',
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    alignSelf: 'center',
    maxHeight: '92%',
    backgroundColor: LUXURY.colors.warmWhite,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.lg,
  },
  grabberArea: {
    alignItems: 'center',
    paddingBottom: SPACING.sm,
    // A generous target: the drag zone should be easy to find without
    // stealing scroll gestures from the body below it.
    paddingTop: SPACING.xs,
  },
  grabber: {
    width: 44,
    height: 4,
    borderRadius: 2,
    backgroundColor: LUXURY.colors.hairline,
  },
  header: {
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.md,
  },
  eyebrow: {
    ...LUXURY.typography.sectionLabel,
  },
  title: {
    ...LUXURY.typography.displayTitle,
    marginTop: SPACING.xs,
  },
  body: {
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.md,
  },
  guidanceBlock: {
    marginTop: SPACING.xs,
  },
  guidance: {
    ...LUXURY.typography.body,
    marginBottom: SPACING.xs,
  },
  privacyNote: {
    ...LUXURY.typography.caption,
    marginTop: SPACING.sm,
    letterSpacing: 0.2,
    textTransform: 'none',
    lineHeight: 18,
  },
  reviewRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  reviewThumb: {
    width: 96,
    height: 128,
    borderRadius: RADIUS.md,
    backgroundColor: LUXURY.colors.champagne,
  },
  removePhotoLink: {
    alignSelf: 'flex-start',
    marginTop: SPACING.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  removePhotoText: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
  },
  generatingBlock: {
    alignItems: 'center',
    paddingVertical: SPACING.xl,
  },
  pulse: {
    position: 'absolute',
    width: 132,
    height: 132,
    borderRadius: 66,
    backgroundColor: LUXURY.colors.plumMuted,
  },
  generatingText: {
    ...LUXURY.typography.body,
    marginTop: SPACING.md,
  },
  stillWorking: {
    ...LUXURY.typography.caption,
    marginTop: SPACING.sm,
    color: LUXURY.colors.stone,
    textAlign: 'center',
    textTransform: 'none',
    letterSpacing: 0.2,
  },
  stepRow: {
    flexDirection: 'row',
    gap: SPACING.xs,
    marginTop: SPACING.md,
  },
  stepDot: {
    width: 28,
    height: 3,
    borderRadius: 2,
    backgroundColor: LUXURY.colors.hairline,
  },
  stepDotReached: {
    backgroundColor: LUXURY.colors.plum,
  },
  stepCount: {
    ...LUXURY.typography.caption,
    marginTop: SPACING.sm,
    color: LUXURY.colors.stone,
  },
  resultBlock: {
    alignItems: 'center',
  },
  resultImage: {
    width: '100%',
    aspectRatio: 0.8,
    borderRadius: RADIUS.lg,
    backgroundColor: LUXURY.colors.champagne,
  },
  aiLabel: {
    ...LUXURY.typography.caption,
    marginBottom: SPACING.sm,
    textAlign: 'center',
  },
  disclaimer: {
    ...LUXURY.typography.caption,
    marginTop: SPACING.sm,
    textAlign: 'center',
    textTransform: 'none',
    letterSpacing: 0.2,
    lineHeight: 18,
    color: LUXURY.colors.stone,
  },
  disclaimerLink: {
    color: LUXURY.colors.plum,
    textDecorationLine: 'underline',
  },
  shopUnavailable: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
    textAlign: 'center',
    textTransform: 'none',
    letterSpacing: 0.2,
  },
  compareToggle: {
    marginTop: SPACING.sm,
    paddingVertical: SPACING.xs,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: LUXURY.colors.hairline,
    minHeight: 44,
    justifyContent: 'center',
  },
  compareText: {
    ...LUXURY.typography.caption,
  },
  notice: {
    marginTop: SPACING.md,
  },
  actions: {
    paddingHorizontal: SPACING.lg,
    gap: SPACING.sm,
  },
});
