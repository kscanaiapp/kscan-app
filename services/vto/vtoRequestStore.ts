/**
 * VTO request lifecycle.
 *
 * Module-scoped rather than React state, for the same reason
 * services/kplus/kplusEntitlementStore.ts is: a late `finally` handler has to
 * be rejectable after the component that started it has unmounted, and the
 * actor-boundary reset has to run without a React tree.
 *
 * THE STALE RESULT RULE. A completed provider promise does not automatically
 * retain application authority. A result may only be applied when BOTH of
 * these still hold:
 *   - its generation token is still the newest one this store issued, and
 *   - the actor context it captured is still current (services/actorContext).
 * Otherwise it is dropped: it cannot update a new screen, attach to another
 * actor, overwrite a newer request, persist anything, or trigger anything
 * downstream. The request may well finish at the provider -- it just has no
 * say here any more.
 *
 * The actor-epoch half matters specifically because person imagery is
 * involved: a user id alone is not enough (sign out and back in as the same
 * user and the id still matches), which is exactly the case advanceActorEpoch
 * exists to reject.
 */

import { createActorRequest, isActorRequestCurrent } from '../actorContext';
import type {
  VtoFailure,
  VtoGarmentInput,
  VtoGenerationResult,
  VtoGenerationStatus,
  VtoInlineGarmentLoader,
  VtoInlineGarmentPayload,
  VtoOrigin,
  VtoPersonInput,
} from '../../types/vto';
import { requestVtoGeneration, type VtoGenerateOutcome } from './vtoClient';
import { toCanonicalVtoCategory } from './vtoEligibility';
import { toVtoFailure } from './vtoFailures';
import { buildVtoPersonPayload, releaseVtoPersonInput } from './vtoPersonInput';
import { dimensionBucket, emitVtoEvent } from './vtoTelemetry';

type Listener = () => void;

export interface VtoSnapshot {
  status: VtoGenerationStatus;
  /** Token of the generation this snapshot describes, or null when idle. */
  requestId: string | null;
  origin: VtoOrigin | null;
  person: VtoPersonInput | null;
  garment: VtoGarmentInput | null;
  result: VtoGenerationResult | null;
  failure: VtoFailure | null;
  retryCount: number;
}

export const IDLE_VTO_SNAPSHOT: VtoSnapshot = Object.freeze({
  status: 'idle' as VtoGenerationStatus,
  requestId: null,
  origin: null,
  person: null,
  garment: null,
  result: null,
  failure: null,
  retryCount: 0,
});

let snapshot: VtoSnapshot = IDLE_VTO_SNAPSHOT;
const listeners = new Set<Listener>();

/** Monotonic generation token. Incremented by every start, cancel, reset and
 *  actor transition, so anything issued before the bump is already stale. */
let generation = 0;

/**
 * VTO-DUP-001. Monotonic INTENT sequence — the client half of the server's
 * idempotency identity (vtoReservation.ts#buildVtoIdempotencyKey).
 *
 * This is deliberately NOT `generation` and no longer `retryCount`.
 *
 *   - `generation` changes on every start and cancel, so using it would give
 *     two rapid taps two different keys and defeat duplicate suppression
 *     entirely. That is why retryCount was chosen originally.
 *   - `retryCount`, however, is reset to 0 by IDLE_VTO_SNAPSHOT whenever the
 *     store moves to a new garment context. So the ordinary session
 *     "try product A, look at product B, come back to A" replayed the exact
 *     inputs of A's earlier key. The server saw a `succeeded` row for that key,
 *     answered `duplicate`, and the user was shown
 *     "You've reached the try-on limit for now." — a limit they had not
 *     reached, for a generation that never ran.
 *
 * The sequence increments at every genuine INTENT boundary — a new photo, a
 * new garment context, an explicit Retry — and NOT on a plain Generate tap. So
 * two taps of one intent still collapse to one paid job, while every new
 * intent is a new one. It is monotonic for the life of the process and reset
 * only at the actor boundary, so it cannot walk backwards into a spent key.
 */
let intentSequence = 0;
/** Counts actor-boundary resets only (sign-out, account change). Surfaces that
 *  hold a garment belonging to the previous actor close when it advances. */
let actorBoundaryEpoch = 0;
/** Different launches must not resurrect the same server idempotency key. */
const intentEpoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
let activeController: AbortController | null = null;
/** Cache derivatives owned by the operation currently in the store. Released
 *  whenever the store moves off them, so no person image outlives its use. */
let ownedUris: string[] = [];

function emit(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener must never corrupt the store.
    }
  }
}

function setSnapshot(next: VtoSnapshot): void {
  snapshot = next;
  emit();
}

export function getVtoSnapshot(): VtoSnapshot {
  return snapshot;
}

export function subscribeToVto(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Invalidates every in-flight generation and aborts the live request. */
function invalidate(): number {
  generation += 1;
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
  return generation;
}

/** Marks a NEW user intent. See intentSequence above for why this is a
 *  different question from "a new request started". */
function advanceIntent(): number {
  intentSequence += 1;
  return intentSequence;
}

function releaseOwnedMedia(): void {
  const uris = ownedUris;
  ownedUris = [];
  if (uris.length > 0) void releaseVtoPersonInput(...uris);
}

/**
 * Clears all VTO state and deletes the person-image derivatives this
 * operation created.
 *
 * Called synchronously (before any await) from
 * resetActorScopedRuntimeState on sign-out and on every detected actor
 * boundary crossing. A person photo, and any visualization made from it,
 * must never survive into the next actor on this device.
 */
export function resetVtoRequestState(): void {
  invalidate();
  advanceIntent();
  releaseOwnedMedia();
  setSnapshot(IDLE_VTO_SNAPSHOT);
}

export function getVtoActorBoundaryEpoch(): number {
  return actorBoundaryEpoch;
}

/**
 * The actor-boundary form of {@link resetVtoRequestState}. Identical clearing,
 * plus a signal that this was a change of ACTOR (not the customer choosing
 * "start over"), so an open try-on sheet still showing the previous actor's
 * garment closes instead of lingering over the next actor's session.
 */
export function resetVtoAtActorBoundary(): void {
  actorBoundaryEpoch += 1;
  resetVtoRequestState();
}

/** Records an explicitly chosen person image, replacing (and deleting) any
 *  previous one. Selection alone starts nothing. */
export function setVtoPersonInput(person: VtoPersonInput, garment: VtoGarmentInput, origin: VtoOrigin): void {
  invalidate();
  // A different photo is a different intent, even for the same product.
  advanceIntent();
  const previous = ownedUris;
  ownedUris = [person.sanitizedUri];
  if (previous.length > 0) void releaseVtoPersonInput(...previous);
  emitVtoEvent('vto_person_selected', {
    origin,
    inputBucket: dimensionBucket(person.width, person.height),
  });
  setSnapshot({
    ...IDLE_VTO_SNAPSHOT,
    status: 'ready',
    origin,
    person,
    garment,
  });
}

export function cancelVtoGeneration(): void {
  const current = snapshot;
  invalidate();
  if (current.status === 'preparing' || current.status === 'generating' || current.status === 'validating_result') {
    emitVtoEvent('vto_request_cancelled', { origin: current.origin ?? undefined });
    setSnapshot({ ...current, status: 'cancelled', failure: null, result: null });
  }
}

/**
 * Closes the VTO sheet WITHOUT ending the session: any in-flight generation
 * is torn down (aborted, its result loses authority under the stale-result
 * rule same as always), but the chosen person photo and its cache files
 * survive. Reopening the sheet -- for the same product or a different one --
 * finds the photo still there instead of asking the user to pick it again.
 *
 * This is the correct handler for "the sheet closed": a navigation away, the
 * unmount that follows `sheetVisible={false}`, or the user tapping Close.
 * None of those are "I am done with this session" -- only an actor
 * transition or the explicit {@link resetVtoRequestState} clear are.
 */
export function leaveVtoSurface(): void {
  const current = snapshot;
  const wasBusy =
    current.status === 'preparing' || current.status === 'generating' || current.status === 'validating_result';
  invalidate();
  if (!wasBusy) return; // idle/ready/success/failed/cancelled are left exactly as they are.
  emitVtoEvent('vto_request_cancelled', { origin: current.origin ?? undefined });
  setSnapshot({
    ...current,
    status: current.person ? 'ready' : 'idle',
    result: null,
    failure: null,
  });
}

/**
 * Reuses the session's existing person photo for a NEW garment context (a
 * different product's Try It On), without re-selecting or re-sanitizing
 * anything. Returns 'no_session' when there is no photo to reuse -- the
 * caller falls back to the ordinary guidance/selection flow in that case.
 *
 * Any result/failure left over from a PREVIOUS garment is dropped here: a
 * generation made for product A must never render as if it belonged to
 * product B just because the sheet reused the same photo.
 */
export function attachSessionPerson(
  garment: VtoGarmentInput,
  origin: VtoOrigin,
): 'attached' | 'no_session' {
  const current = snapshot;
  if (!current.person) return 'no_session';
  invalidate();
  // VTO-DUP-001. A different garment context is a different intent. Without
  // this, returning to a product already tried in this session rebuilt the
  // exact key of the earlier attempt and was refused as a duplicate.
  advanceIntent();
  setSnapshot({
    ...IDLE_VTO_SNAPSHOT,
    status: 'ready',
    origin,
    person: current.person,
    garment,
  });
  return 'attached';
}

export interface StartVtoOptions {
  garment: VtoGarmentInput;
  /**
   * VTO Evolution 2.0. The lower garment of a paired outfit (`garment` is then
   * the upper one). Absent for every single-garment generation, which is
   * therefore unchanged. Resolved by services/vto/vtoOutfitSelection.ts, which
   * never produces a lower garment without a customer-chosen top.
   */
  outfitBottom?: VtoGarmentInput;
  origin: VtoOrigin;
  devScenario?: string;
  /**
   * Proof that the customer agreed to send their photo to the external AI
   * service (services/vto/vtoConsent.ts). useVirtualTryOn supplies it from the
   * synchronous consent check, in the same call that starts the generation.
   * Exactly `true` counts: absent, false, or anything merely truthy is no proof.
   * Read only by the backstop at the top of startVtoGeneration and
   * retryVtoGeneration.
   */
  consentGranted?: boolean;
  reviewConfig?: () => Promise<boolean>;
  checkConsent?: () => boolean;
  review?: (message: string, signal: AbortSignal) => Promise<boolean>;
  /**
   * Reads a user-supplied garment's bytes for THIS attempt. Supplied by the
   * surface that owns the device-local source; the store holds no storage
   * capability of its own. Required for that source: without it the attempt
   * fails closed before anything leaves the device.
   */
  loadInlineGarment?: VtoInlineGarmentLoader;
  /** Injected in tests. */
  generate?: typeof requestVtoGeneration;
  buildPayload?: typeof buildVtoPersonPayload;
}

/**
 * Runs one generation.
 *
 * Duplicate-tap safety is structural, not a debounce: a second call
 * increments the token and aborts the first, so two taps can never leave two
 * live generations racing to write the same state. The older one loses
 * authority the instant the newer one starts.
 */
export async function startVtoGeneration(options: StartVtoOptions): Promise<void> {
  // CONSENT BACKSTOP. The real transport can never be reached without a proof
  // that the customer agreed to send their photo to the external AI service.
  //
  // It keys on the REAL transport -- `generate` not injected -- because consent
  // protects exactly the off-device transmission. A caller that injects its own
  // `generate` (the lifecycle tests do) never touches the network, so there is
  // nothing to protect there. The sheet asks before it gets here; this is what
  // keeps a path that forgot to ask, such as the Live handoff or a future entry
  // point, from sending anyway.
  //
  // It returns before ANY state changes: a refused start leaves the snapshot,
  // the intent sequence and the telemetry exactly as they were.
  if (!options.generate && options.consentGranted !== true) return;
  const current = snapshot;
  const person = current.person;
  if (!person) {
    setSnapshot({
      ...current,
      status: 'failed',
      failure: toVtoFailure('invalid_person_input'),
    });
    return;
  }

  const supersededInFlight =
    current.status === 'preparing' || current.status === 'generating' || current.status === 'validating_result';

  const token = invalidate();
  const actorRequest = createActorRequest();
  const controller = new AbortController();
  activeController = controller;
  const requestId = `vtoreq_${token}_${actorRequest.requestId}`;

  if (supersededInFlight) {
    emitVtoEvent('vto_request_superseded', { origin: options.origin });
  }

  const isCurrent = () => token === generation && isActorRequestCurrent(actorRequest);
  const generate = options.generate ?? requestVtoGeneration;
  const buildPayload = options.buildPayload ?? buildVtoPersonPayload;

  setSnapshot({
    ...current,
    status: 'preparing',
    requestId,
    origin: options.origin,
    garment: options.garment,
    result: null,
    failure: null,
  });

  emitVtoEvent('vto_request_start', {
    origin: options.origin,
    // The CANONICAL token, never the raw category text: a retailer's free-form
    // string is content, and the allowlist would drop it anyway.
    category: toCanonicalVtoCategory(options.garment.category),
    retryCount: current.retryCount,
    inputBucket: dimensionBucket(person.width, person.height),
  });

  // USER-SUPPLIED GARMENT. Its bytes are read HERE, at the moment of an
  // explicit generation and after the consent backstop above -- never when an
  // offer was shown or a sheet was opened. The loader re-verifies the source it
  // was created for, so a garment that changed, expired or belongs to another
  // account yields no bytes and the attempt ends before the person image is
  // even prepared. The data URI lives in this call frame only: it is not put in
  // the snapshot, and nothing here records it.
  let garmentDataUri: string | undefined;
  if (options.garment.source?.type === 'user_supplied_garment') {
    const loaded: VtoInlineGarmentPayload = options.loadInlineGarment
      ? await options.loadInlineGarment(options.garment).catch(() => ({ ok: false as const }))
      : { ok: false };
    if (!isCurrent()) return;
    if (loaded.ok !== true) {
      applyFailure(token, actorRequest, requestId, options.origin, 'invalid_garment_input');
      return;
    }
    garmentDataUri = loaded.dataUri;
  }

  let outfitBottomDataUri: string | undefined;
  if (options.outfitBottom?.source?.type === 'user_supplied_garment') {
    if (options.garment.source?.type === 'user_supplied_garment') {
      // One device-local garment per outfit, as the server requires.
      applyFailure(token, actorRequest, requestId, options.origin, 'invalid_garment_input');
      return;
    }
    const loaded: VtoInlineGarmentPayload = options.loadInlineGarment
      ? await options.loadInlineGarment(options.outfitBottom).catch(() => ({ ok: false as const }))
      : { ok: false };
    if (!isCurrent()) return;
    if (loaded.ok !== true) {
      applyFailure(token, actorRequest, requestId, options.origin, 'invalid_garment_input');
      return;
    }
    outfitBottomDataUri = loaded.dataUri;
  }

  const payload = await buildPayload(person);
  if (!isCurrent()) {
    if (payload.ok) void releaseVtoPersonInput(payload.transientUri);
    return;
  }
  if (!payload.ok) {
    applyFailure(token, actorRequest, requestId, options.origin, 'invalid_person_input');
    return;
  }
  // The compressed derivative is a second cache file; the store owns it too
  // so it cannot outlive the operation.
  ownedUris = [...new Set([...ownedUris, payload.transientUri])];

  const prepare = options.reviewConfig ? await options.reviewConfig().catch(() => null) : false;
  if (!isCurrent()) return;
  if (prepare === null || (prepare && !options.review)) {
    applyFailure(token, actorRequest, requestId, options.origin, 'feature_disabled');
    return;
  }
  if (!prepare) setSnapshot({ ...getVtoSnapshot(), status: 'generating' });

  const outcome: VtoGenerateOutcome | null = await generate({
    requestId,
    origin: options.origin,
    garment: options.garment,
    personDataUri: payload.dataUri,
    ...(options.checkConsent ? { stillAuthorized: () => isCurrent() && options.checkConsent!() } : {}),
    ...(prepare ? {
      reviewContext: options.garment.reviewContext,
      review: async (message: string, signal: AbortSignal) => {
        const accepted = await options.review!(message, signal);
        if (!isCurrent() || !accepted || signal.aborted) return false;
        setSnapshot({ ...getVtoSnapshot(), status: 'generating' });
        return true;
      },
    } : {}),
    ...(garmentDataUri !== undefined ? { garmentDataUri } : {}),
    ...(options.outfitBottom ? { outfitBottom: options.outfitBottom } : {}),
    ...(outfitBottomDataUri !== undefined ? { outfitBottomDataUri } : {}),
    signal: controller.signal,
    // VTO-QUOTA-001 / VTO-DUP-001. The INTENT SEQUENCE is the attempt
    // generation. See intentSequence above: neither the store token (changes
    // per tap) nor retryCount (resets with every garment context) draws the
    // boundary the server's idempotency identity needs.
    requestGeneration: `${intentEpoch}:${intentSequence}`,
    devScenario: options.devScenario,
  }).catch(() => null);

  // THE STALE RESULT RULE, enforced at the single point a result could land.
  if (!isCurrent()) return;

  if (!outcome) {
    applyFailure(token, actorRequest, requestId, options.origin, 'unknown');
    return;
  }

  // `=== false` rather than `!outcome.ok`: this project's tsconfig does not
  // enable strictNullChecks, and the explicit comparison is what narrows a
  // discriminated union under it (the same idiom kplusClient/kplusEntitlementStore use).
  if (outcome.ok === false) {
    applyFailure(token, actorRequest, requestId, options.origin, outcome.code, {
      retryAfterSeconds: outcome.retryAfterSeconds,
    });
    return;
  }

  setSnapshot({ ...getVtoSnapshot(), status: 'validating_result' });
  if (!isCurrent()) return;

  const result: VtoGenerationResult = {
    requestId,
    provider: outcome.provider,
    ...(outcome.reviewed ? { reviewed: true as const } : {}),
    dataUri: outcome.dataUri,
    mediaType: outcome.mediaType,
    width: outcome.width,
    height: outcome.height,
    isAiVisualization: true,
    latencyMs: outcome.latencyMs,
  };

  emitVtoEvent('vto_request_success', {
    origin: options.origin,
    provider: outcome.provider,
    latencyMs: outcome.latencyMs,
    outputBucket: dimensionBucket(outcome.width, outcome.height),
    retryCount: getVtoSnapshot().retryCount,
  });

  activeController = null;
  setSnapshot({ ...getVtoSnapshot(), status: 'success', result, failure: null });
}

function applyFailure(
  token: number,
  actorRequest: ReturnType<typeof createActorRequest>,
  requestId: string,
  origin: VtoOrigin,
  code: string,
  guidance?: { retryAfterSeconds?: number },
): void {
  if (token !== generation || !isActorRequestCurrent(actorRequest)) return;
  const failure = toVtoFailure(code, guidance);
  activeController = null;
  if (failure.code === 'cancelled') {
    emitVtoEvent('vto_request_cancelled', { origin });
    setSnapshot({ ...getVtoSnapshot(), status: 'cancelled', requestId, result: null, failure: null });
    return;
  }
  emitVtoEvent('vto_request_failure', { origin, failureCode: failure.code });
  setSnapshot({ ...getVtoSnapshot(), status: 'failed', requestId, result: null, failure });
}

/** A deliberate second attempt. Retry is never automatic: a generation costs
 *  real money and sends the user's photo again, so it happens only because a
 *  person asked for it. */
export async function retryVtoGeneration(options: StartVtoOptions): Promise<void> {
  // The same backstop as startVtoGeneration, and BEFORE the retry bookkeeping
  // below: a refused retry made no attempt, so it must not advance the intent
  // sequence, bump retryCount or emit vto_retry.
  if (!options.generate && options.consentGranted !== true) return;
  const current = getVtoSnapshot();
  // An explicit Retry is a new intent by definition -- that is the whole point
  // of the affordance, and the server honours it as separately counted work.
  advanceIntent();
  emitVtoEvent('vto_retry', { origin: options.origin, retryCount: current.retryCount + 1 });
  setSnapshot({ ...current, retryCount: current.retryCount + 1 });
  await startVtoGeneration(options);
}

export const __vtoStoreInternals = {
  getGeneration: () => generation,
  getIntentSequence: () => intentSequence,
  hasActiveController: () => activeController !== null,
  getOwnedUris: () => [...ownedUris],
};
