/**
 * VTO generation orchestration.
 *
 * Separated from index.ts so the whole authority chain is callable as a
 * plain function in tests. A module whose only entry point is Deno.serve can
 * be asserted about only by reading its own source text, and a source-text
 * test is green over code that cannot actually run.
 *
 * Server-controlled orchestration for Virtual Try-On. The client can start a
 * try-on; it cannot decide who it is, whether the feature is on, whether it
 * is entitled, which provider runs, what credential is used, or what counts
 * as a valid result.
 *
 * Order is deliberate and fail-closed at every step:
 *   1. drain the request body (see BODY DRAIN below)
 *   2. authenticate  -- identity comes from the verified JWT only
 *   3. account guard -- a deactivated/locked account reaches no provider
 *   4. feature control (app_config) -- disabled means nothing runs
 *   5. K+ entitlement (user_entitlements) -- the existing authority, unchanged
 *   6. eligibility   -- server re-derives it; the client's opinion is advisory
 *                       (a `user_supplied_garment` is validated here too: its
 *                       content hash is recomputed and must equal its fingerprint)
 *   7. person input  -- shape and size bounds
 *   8. provider adapter -- selected by server config, never by the body
 *   9. result validation -- 200 from a provider is not a displayable result
 *
 * BODY DRAIN. Supabase Edge Functions hang for ~160s and then 503 when a
 * handler responds without consuming a request body that was already being
 * streamed to it. Every early return here therefore happens AFTER the body
 * has been read. This is why parsing precedes authentication -- parsing is
 * cheap and total, and no parsed value is trusted for identity.
 *
 * QUOTA AND BILLING ARE NOT THE SAME QUESTION. The reservation is taken
 * BEFORE the provider call, because that is what makes a double tap collapse
 * to one paid job. But a reservation is a claim on a paid call, not proof one
 * happened: when the adapter reports `billable: false` (the vendor gateway
 * refused, or the submit was never sent) the attempt is RELEASED rather than
 * settled, so an outage the user did not cause does not consume their day.
 * Anything from a successful submit onwards stays counted.
 *
 * NO PERSISTENCE. This function writes no row and no Storage object. The
 * person image exists only for the life of this request; the result is
 * returned inline and never stored. VTO is visualization and evidence -- it
 * is not ownership, not a Closet write, and not a style signal.
 *
 * NO FIT, NO BODY INFERENCE. Nothing here derives measurements, size advice,
 * body composition, or any health/body judgement, and no such field exists in
 * the contract for one to be smuggled into.
 */

import {
  assertAccountActive,
  corsHeaders,
  json,
  requireUser,
  shortUserId,
} from '../_shared/deletion/common.ts';
import {
  VTO_INLINE_GARMENT_REQUEST_BODY_MAX_CHARS,
  VTO_ORIGINS,
  VTO_PERSON_PAYLOAD_MAX_CHARS,
  VTO_REQUEST_BODY_MAX_CHARS,
  type VtoFailureCode,
  type VtoOrigin,
} from './vtoContract.ts';
import { evaluateServerVtoEligibility } from './vtoEligibility.ts';
import { readVtoFeatureConfig } from './vtoFeatureControl.ts';
import { resolveVtoEntitlement } from './vtoEntitlement.ts';
import { assertSafeRemoteMediaUrl } from '../_shared/net/safeRemoteMedia.ts';
import {
  buildVtoIdempotencyKey,
  completeVtoGeneration,
  isVtoAttemptSucceeded,
  recordVtoProviderTask,
  releaseVtoGeneration,
  reserveVtoGeneration,
} from './vtoReservation.ts';
import { describePlan, recovery, resultContext } from './vtoIntelligence.ts';
import { validateVtoResultMedia } from './vtoResultValidation.ts';
import { dimensionBucket, logVtoEvent, payloadBucket } from './vtoTelemetry.ts';
import { isMockVtoScenario, resolveVtoProvider } from './providers/index.ts';
import { resolveOwnedVtoGarment, type OwnedVtoGarment } from './vtoOwnedGarment.ts';
import {
  isUserSuppliedVtoGarmentSource,
  resolveUserSuppliedVtoGarment,
  type UserSuppliedVtoGarment,
} from './vtoUserSuppliedGarment.ts';
import {
  countInlineOutfitGarments,
  isVtoOutfitRequest,
  providerSupportsOutfitShape,
  resolveVtoOutfit,
  toProviderBottomGarment,
} from './vtoOutfit.ts';
import { DISABLED_VTO_OUTFIT_CONFIG } from './vtoFeatureControl.ts';
import {
  VTO_OUTFIT_CONTRACT_VERSION,
  type VtoGarmentSlot,
  type VtoOutfitShape,
  type VtoProviderBottomGarment,
} from './vtoContract.ts';

/**
 * Everything downstream of eligibility needs, whichever request contract
 * produced it. The single-garment path fills it from exactly the values it
 * always used, so its behaviour is unchanged; the outfit path fills it from
 * vtoOutfit.ts.
 */
interface VtoGenerationPlan {
  slot: VtoGarmentSlot;
  canonicalCategory: string;
  garmentImageUrl: string;
  garmentDataUri?: string;
  bottomGarment?: VtoProviderBottomGarment;
  /** Set only for an outfit request; checked against the provider capability. */
  outfitShape?: VtoOutfitShape;
  idempotencyProductRef: string;
  idempotencyMedia: string;
  telemetrySlot: string;
  telemetryCategory: string;
  responseExtras: Record<string, unknown>;
}

/** Wall-clock ceiling on one generation attempt. Bounded well inside the
 *  platform's own request budget so a hung provider surfaces as a clean
 *  provider_timeout instead of an opaque gateway error. */
const GENERATION_TIMEOUT_MS = 45_000;

/**
 * Hard ceilings on the whole request body.
 *
 * TWO, ON PURPOSE. The absolute ceiling is the only one that can be applied
 * before any parse work, so it is the larger: a person payload plus exactly one
 * bounded inline garment. But only the `user_supplied_garment` source may carry that
 * second payload, so once the body is parsed every OTHER source is held to the
 * ceiling it always had. Adding an inline garment therefore widened nothing for
 * a commerce or Closet request.
 */
const ABSOLUTE_MAX_BODY_CHARS = VTO_INLINE_GARMENT_REQUEST_BODY_MAX_CHARS;
const MAX_BODY_CHARS = VTO_REQUEST_BODY_MAX_CHARS;

const PERSON_DATA_URI_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

const HTTP_STATUS_BY_FAILURE: Readonly<Record<VtoFailureCode, number>> = {
  invalid_person_input: 422,
  invalid_garment_input: 422,
  unsupported_category: 422,
  provider_rejected_input: 422,
  provider_moderation: 422,
  provider_timeout: 504,
  provider_unavailable: 503,
  rate_limited: 429,
  quota_exhausted: 429,
  request_in_flight: 429,
  result_unavailable: 409,
  provider_busy: 503,
  generation_failed: 502,
  invalid_output: 502,
  authorization_failed: 401,
  entitlement_required: 403,
  feature_disabled: 403,
  network_failure: 502,
  cancelled: 499,
  unknown: 500,
};

const RETRYABLE: ReadonlySet<VtoFailureCode> = new Set<VtoFailureCode>([
  'provider_rejected_input',
  'provider_moderation',
  'provider_timeout',
  'provider_unavailable',
  'rate_limited',
  'quota_exhausted',
  'generation_failed',
  'result_unavailable',
  'provider_busy',
  'invalid_output',
  'network_failure',
  'invalid_person_input',
]);

/** Eligibility vocabulary to failure vocabulary. Two eligibility reasons
 *  describe the item's data rather than an attempt, so they are mapped
 *  explicitly instead of leaking a name the client's taxonomy lacks. */
const INELIGIBILITY_TO_FAILURE: Readonly<Record<string, VtoFailureCode>> = {
  unsupported_category: 'unsupported_category',
  missing_garment_image: 'invalid_garment_input',
  invalid_product_reference: 'invalid_garment_input',
  feature_disabled: 'feature_disabled',
  entitlement_required: 'entitlement_required',
  provider_unavailable: 'provider_unavailable',
};

interface FailureContext {
  enhanced?: boolean;
  requestId: string;
  uid?: string;
  origin?: string;
  provider?: string;
  stage: string;
  providerDetail?: string;
  latencyMs?: number;
  retryAfterSeconds?: number;
}

/**
 * The single failure exit. Every denial and every error leaves through here,
 * so the response shape is uniform and a provider's own words can never be
 * one of the branches.
 */
function fail(code: VtoFailureCode, context: FailureContext): Response {
  logVtoEvent('vto_generate_failed', {
    requestId: context.requestId,
    uid: context.uid,
    origin: context.origin,
    provider: context.provider,
    stage: context.stage,
    failureCode: code,
    providerDetail: context.providerDetail,
    latencyMs: context.latencyMs,
    retryAfterSeconds: context.retryAfterSeconds,
  });
  const error: Record<string, unknown> = { code, retryable: RETRYABLE.has(code) };
  if (context.enhanced) error.recovery = recovery(code);
  if (typeof context.retryAfterSeconds === 'number') {
    error.retryAfterSeconds = context.retryAfterSeconds;
  }
  return json(
    {
      requestId: context.requestId,
      status: 'failed',
      error,
    },
    HTTP_STATUS_BY_FAILURE[code],
  );
}

function normalizeOrigin(value: unknown): VtoOrigin {
  return typeof value === 'string' && (VTO_ORIGINS as readonly string[]).includes(value)
    ? (value as VtoOrigin)
    : 'commerce_product';
}

/** A client-supplied correlation token, echoed so the app can match a late
 *  response to the request that asked for it. Treated as an opaque label:
 *  bounded, character-restricted, and never used for authorization. */
function normalizeRequestId(value: unknown): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[A-Za-z0-9_.:-]{1,64}$/.test(trimmed)) return trimmed;
  }
  return 'unlabelled';
}

const GENERATING_INTENTS: ReadonlySet<string> = new Set(['single', 'outfit', 'replace']);

// Short-lived proof of review, never a spending credential. Use a dedicated
// deployment key so a new isolate can recheck the same plan. No server state.
async function bindReview(
  secret: string, actor: string, body: Record<string, unknown>, plan: VtoGenerationPlan,
  provider: string, expires: number, proof?: string,
) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const data = encoder.encode(JSON.stringify([
    'vto-review-v1', actor, expires, provider, body.requestId, body.requestGeneration,
    body.origin, body.person, body.garment, body.outfit, body.reviewContext,
    plan.telemetryCategory, plan.telemetrySlot, plan.idempotencyProductRef, plan.idempotencyMedia,
    // The reviewed intent travels with the confirmation, so the result describes
    // what was reviewed. Never a generation input.
    body.intentText ?? null, body.replacementIntent ?? null,
  ]));
  if (proof !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(proof)) return false;
    return crypto.subtle.verify('HMAC', key, Uint8Array.from(proof.match(/../g)!, v => parseInt(v, 16)), data);
  }
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, data)),
    n => n.toString(16).padStart(2, '0')).join('');
}

export interface VtoHandlerDeps {
  reviewKey?: () => string | undefined;
  resolveOwnedVtoGarment: typeof resolveOwnedVtoGarment;
  resolveUserSuppliedVtoGarment: typeof resolveUserSuppliedVtoGarment;
  requireUser: typeof requireUser;
  assertAccountActive: typeof assertAccountActive;
  readVtoFeatureConfig: typeof readVtoFeatureConfig;
  resolveVtoEntitlement: typeof resolveVtoEntitlement;
  resolveVtoProvider: typeof resolveVtoProvider;
  reserveVtoGeneration: typeof reserveVtoGeneration;
  recordVtoProviderTask: typeof recordVtoProviderTask;
  completeVtoGeneration: typeof completeVtoGeneration;
  isVtoAttemptSucceeded: typeof isVtoAttemptSucceeded;
  releaseVtoGeneration: typeof releaseVtoGeneration;
  generationTimeoutMs: number;
  devScenariosAllowed: () => boolean;
}

export const defaultVtoHandlerDeps: VtoHandlerDeps = {
  resolveOwnedVtoGarment,
  resolveUserSuppliedVtoGarment,
  requireUser,
  assertAccountActive,
  readVtoFeatureConfig,
  reviewKey: () => Deno.env.get('VTO_REVIEW_SIGNING_KEY'),
  resolveVtoEntitlement,
  resolveVtoProvider,
  reserveVtoGeneration,
  recordVtoProviderTask,
  completeVtoGeneration,
  isVtoAttemptSucceeded,
  releaseVtoGeneration,
  generationTimeoutMs: GENERATION_TIMEOUT_MS,
  devScenariosAllowed: () => Deno.env.get('VTO_ALLOW_DEV_SCENARIOS') === 'true',
};

export async function handleVtoRequest(
  req: Request,
  overrides: Partial<VtoHandlerDeps> = {},
): Promise<Response> {
  // An explicitly-undefined override must fall back to the real dependency
  // rather than blanking it -- a plain spread would install `undefined` and
  // turn a test's "use the default here" into a runtime TypeError.
  const deps: VtoHandlerDeps = { ...defaultVtoHandlerDeps };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (deps as unknown as Record<string, unknown>)[key] = value;
  }

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  // Read the body FIRST, even for a request we are about to reject on method:
  // responding without draining a streamed body is what produced the 160s
  // hang / 503 in this project's other Edge Functions.
  let rawBodyText = '';
  try {
    rawBodyText = await req.text();
  } catch {
    rawBodyText = '';
  }

  if (req.method !== 'POST') {
    return json({ status: 'failed', error: { code: 'unknown', retryable: false } }, 405);
  }

  if (rawBodyText.length > ABSOLUTE_MAX_BODY_CHARS) {
    return fail('invalid_person_input', { requestId: 'unlabelled', stage: 'body_size' });
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = rawBodyText ? JSON.parse(rawBodyText) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = {};
  }

  // Only a request that NAMES the inline-garment source may use the larger
  // ceiling. Naming it buys the room and nothing else: the source is validated
  // in full at step 6, after identity, the kill switch and K+.
  // Nest the entire preview so older handlers see neither garment nor person.
  const preview = Object.hasOwn(body, 'prepareV1');
  if (preview) {
    const payload = body.prepareV1;
    if (Object.keys(body).length !== 1 || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return fail('invalid_garment_input', { requestId: 'unlabelled', stage: 'preview_shape' });
    }
    body = payload as Record<string, unknown>;
  }
  const outfitRequested = isVtoOutfitRequest(body);
  const namesInlineGarment = isUserSuppliedVtoGarmentSource(
    (body.garment as { source?: unknown } | null | undefined)?.source,
  ) || (outfitRequested && countInlineOutfitGarments(body.outfit) >= 1);
  if (!namesInlineGarment && rawBodyText.length > MAX_BODY_CHARS) {
    return fail('invalid_person_input', { requestId: 'unlabelled', stage: 'body_size' });
  }

  const requestId = normalizeRequestId(body.requestId);
  const origin = normalizeOrigin(body.origin);

  // -- 2. Identity: the verified JWT, and nothing else -----------------------
  let authUser;
  try {
    authUser = await deps.requireUser(req);
  } catch {
    return fail('authorization_failed', { requestId, origin, stage: 'authenticate' });
  }
  const uid = shortUserId(authUser.id);

  // -- 3. Account guard ------------------------------------------------------
  try {
    await deps.assertAccountActive(authUser.id);
  } catch {
    return fail('authorization_failed', { requestId, uid, origin, stage: 'account_guard' });
  }

  // -- 4. Feature control (kill switch) --------------------------------------
  const config = await deps.readVtoFeatureConfig();
  if (!config.enabled) {
    return fail('feature_disabled', { requestId, uid, origin, stage: 'feature_control' });
  }

  // -- 5. K+ entitlement, via the existing authority -------------------------
  const enhanced = preview || Object.hasOwn(body, 'confirmedV1');
  if (enhanced) {
    if (config.integratedIntelligenceV1 !== true) {
      return fail('feature_disabled', { enhanced, requestId, uid, origin, stage: 'intelligence_control' });
    }
    const allowed = ['requestId', 'origin', 'person', 'garment', 'outfit', 'requestGeneration', 'consentConfirmed', 'reviewContext',
      'intentText', 'replacementIntent', ...(preview ? [] : ['confirmedV1', 'reviewExpires', 'reviewProof'])];
    if (Object.keys(body).some(key => !allowed.includes(key)) || (!preview && body.confirmedV1 !== true)) {
      return fail('invalid_garment_input', { enhanced, requestId, uid, origin, stage: 'intelligence_shape' });
    }
    if (body.consentConfirmed !== true) {
      return json({ requestId, status: 'failed', error: { code: 'authorization_failed', retryable: false,
        recovery: 'confirm_photo_permission' } }, 403);
    }
  }
  const entitlement = await deps.resolveVtoEntitlement(authUser.id);
  if (entitlement.state === 'unknown') {
    return fail('authorization_failed', { enhanced, requestId, uid, origin, stage: 'entitlement_read' });
  }
  if (entitlement.state !== 'active') {
    return fail('entitlement_required', { enhanced, requestId, uid, origin, stage: 'entitlement' });
  }

  // -- 6. Eligibility, re-derived here ---------------------------------------
  let plan: VtoGenerationPlan;
  if (outfitRequested) {
    // VTO Evolution 2.0 -- versioned OUTFIT request. Its own, independent,
    // default-OFF control: single-garment AI Photo is unaffected by it.
    if (body.garment !== undefined) {
      return fail('invalid_garment_input', { enhanced, requestId, uid, origin, stage: 'outfit_ambiguous' });
    }
    const outfitConfig = config.outfit ?? DISABLED_VTO_OUTFIT_CONFIG;
    if (!outfitConfig.enabled) {
      return fail('feature_disabled', { enhanced, requestId, uid, origin, stage: 'outfit_feature_control' });
    }
    const resolvedOutfit = await resolveVtoOutfit(body.outfit, {
      actorId: authUser.id,
      supportedCategories: config.supportedCategories,
      outfit: outfitConfig,
      resolveOwned: deps.resolveOwnedVtoGarment,
      resolveSupplied: deps.resolveUserSuppliedVtoGarment,
      assertSafeUrl: assertSafeRemoteMediaUrl,
    });
    if (resolvedOutfit.ok === false) {
      return fail(resolvedOutfit.code, {
        enhanced, requestId, uid, origin, stage: resolvedOutfit.stage,
        // A fixed reason code -- never a URL, payload, hash or category text.
        providerDetail: resolvedOutfit.detail,
      });
    }
    const outfitGarments = [resolvedOutfit.primary, ...(resolvedOutfit.bottom ? [resolvedOutfit.bottom] : [])];
    plan = {
      slot: resolvedOutfit.primary.slot,
      canonicalCategory: resolvedOutfit.primary.canonicalCategory,
      garmentImageUrl: resolvedOutfit.primary.garmentImageUrl,
      ...(resolvedOutfit.primary.garmentDataUri !== undefined
        ? { garmentDataUri: resolvedOutfit.primary.garmentDataUri }
        : {}),
      ...(resolvedOutfit.bottom ? { bottomGarment: toProviderBottomGarment(resolvedOutfit.bottom) } : {}),
      outfitShape: resolvedOutfit.shape,
      idempotencyProductRef: resolvedOutfit.productRefIdentity,
      idempotencyMedia: resolvedOutfit.mediaIdentity,
      telemetrySlot: `outfit_${resolvedOutfit.shape}`,
      telemetryCategory: outfitGarments.map((g) => g.canonicalCategory).join('+'),
      // Each result is bound to the exact identities that produced it, so the
      // client can keep every look attached to its own products.
      responseExtras: {
        outfit: {
          version: VTO_OUTFIT_CONTRACT_VERSION,
          shape: resolvedOutfit.shape,
          garments: outfitGarments.map((g) => ({
            slot: g.slot, productRef: g.productRef, source: g.source,
          })),
        },
      },
    };
  } else {
    let garment = (body.garment && typeof body.garment === 'object' && !Array.isArray(body.garment)
      ? body.garment
      : {}) as Record<string, unknown>;
    let ownedGarment: OwnedVtoGarment | null = null;
    let suppliedGarment: UserSuppliedVtoGarment | null = null;
    if (isUserSuppliedVtoGarmentSource(garment.source)) {
      // USER-SUPPLIED GARMENT. Bounded garment media the authenticated client is
      // sending inline for this one request. It is not an ownership claim:
      // nothing is read from or written to the Closet, and no device-local id is
      // consumed. It is only ever the bytes its own fingerprint names -- the hash
      // is recomputed, not believed.
      //
      // ORIGIN IS NOT CONSULTED. `origin` is a label the client picks, so it
      // cannot prove where an image came from. It is recorded as bounded metadata
      // and nothing else: it neither grants nor refuses this source. What
      // authorizes the request is everything above -- the verified JWT, the
      // account guard, the kill switch and canonical K+ -- and everything below:
      // eligibility, the person input, the K+ recheck and the quota reservation.
      // What validates the GARMENT is its own payload bounds and recomputed hash.
      // That it came from Elise is enforced where it can be: by the app-owned
      // offer and its device-local binding, on the device.
      const resolved = await deps.resolveUserSuppliedVtoGarment(garment);
      if (resolved.ok === false) {
        return fail(resolved.code, {
          enhanced, requestId, uid, origin, stage: 'user_supplied_garment',
          // A fixed reason code -- never the payload, the hash or the category.
          providerDetail: resolved.detail,
        });
      }
      suppliedGarment = resolved.garment;
      garment = { productRef: suppliedGarment.productRef, category: suppliedGarment.category };
    } else if (garment.source !== undefined || origin === 'closet_item') {
      const source = garment.source as { type?: unknown; closetItemId?: unknown } | null;
      if (!source || source.type !== 'closet_item' || origin !== 'closet_item') {
        return fail('invalid_garment_input', { enhanced, requestId, uid, origin, stage: 'garment_source' });
      }
      const resolved = await deps.resolveOwnedVtoGarment(authUser.id, source.closetItemId);
      if (resolved.ok === false) return fail(resolved.code, { enhanced, requestId, uid, origin, stage: 'owned_garment' });
      ownedGarment = resolved.garment;
      garment = { ...ownedGarment };
    }
    // SEC-KPLUS-002 — the garment image URL is CALLER-SUPPLIED. Eligibility only
    // checked `protocol === 'https:'`, which admits loopback, RFC1918, link-local
    // and the cloud metadata endpoint. Validate network topology before this URL
    // can reach a paid third-party provider. Retailer-neutral: this rejects
    // addresses, never brands.
    // An inline garment has no URL: there is nothing for the server to fetch, so
    // there is no topology to validate and the check is not consulted at all.
    const garmentUrlCheck = suppliedGarment
      ? { ok: true as const, url: '' }
      : assertSafeRemoteMediaUrl(garment.imageUrl);
    if (!garmentUrlCheck.ok) {
      return fail('invalid_garment_input', {
        enhanced, requestId,
        uid,
        origin,
        stage: 'garment_url_safety',
        // Reason only -- never the rejected URL itself.
        providerDetail: garmentUrlCheck.reason,
      });
    }

    const eligibility = evaluateServerVtoEligibility({
      category: garment.category,
      // The NORMALIZED, validated URL, never the caller's raw string.
      garmentImageUrl: garmentUrlCheck.url,
      productRef: garment.productRef,
      supportedCategories: config.supportedCategories,
      inlineGarmentMedia: suppliedGarment !== null,
    });
    if (!eligibility.eligible) {
      return fail(INELIGIBILITY_TO_FAILURE[eligibility.reason] ?? 'unknown', {
        enhanced, requestId,
        uid,
        origin,
        stage: 'eligibility',
      });
    }
    plan = {
      slot: eligibility.slot,
      canonicalCategory: eligibility.canonicalCategory,
      garmentImageUrl: eligibility.garmentImageUrl,
      ...(suppliedGarment ? { garmentDataUri: suppliedGarment.garmentDataUri } : {}),
      idempotencyProductRef: String(garment.productRef ?? ''),
      idempotencyMedia:
        suppliedGarment?.mediaIdentity ?? ownedGarment?.mediaIdentity ?? eligibility.garmentImageUrl,
      telemetrySlot: eligibility.slot,
      telemetryCategory: eligibility.canonicalCategory,
      responseExtras: {
        ...(ownedGarment ? { garmentSource: ownedGarment.source } : {}),
        ...(suppliedGarment ? { garmentSource: suppliedGarment.source } : {}),
      },
    };
  }

  // -- 7. Person input -------------------------------------------------------
  const person = (body.person && typeof body.person === 'object' && !Array.isArray(body.person)
    ? body.person
    : {}) as Record<string, unknown>;
  const personDataUri = typeof person.dataUri === 'string' ? person.dataUri : '';
  if (
    !PERSON_DATA_URI_PATTERN.test(personDataUri)
    || personDataUri.length > VTO_PERSON_PAYLOAD_MAX_CHARS
  ) {
    return fail('invalid_person_input', { enhanced, requestId, uid, origin, stage: 'person_input' });
  }

  // -- 8. Provider: chosen by server config, never by the request ------------
  // A mock scenario may be driven from the request ONLY when the deployment
  // has explicitly opted in via VTO_ALLOW_DEV_SCENARIOS. Production leaves it
  // unset, so a body can never steer generation behaviour there.
  const devScenariosAllowed = deps.devScenariosAllowed();
  const requestedScenario = devScenariosAllowed && isMockVtoScenario(body.devScenario)
    ? body.devScenario
    : undefined;
  const configuredScenario = isMockVtoScenario(config.mockScenario) ? config.mockScenario : undefined;

  const selection = deps.resolveVtoProvider({
    providerId: config.provider,
    scenario: requestedScenario ?? configuredScenario,
    latencyMs: config.mockLatencyMs ?? undefined,
  });
  if (!selection.ok) {
    return fail('provider_unavailable', {
      enhanced, requestId,
      uid,
      origin,
      provider: config.provider,
      stage: 'provider_resolve',
    });
  }

  // -- 8a. Outfit shape vs the SELECTED provider's declared capability -------
  // Refused before the entitlement recheck and the reservation: nothing is
  // reserved, nothing is bought. An adapter that declares no capability is
  // single-garment only, and no shape is ever faked (no fabricated top).
  if (plan.outfitShape && !providerSupportsOutfitShape(plan.outfitShape, selection.provider.outfitCapability)) {
    return fail('unsupported_category', {
      enhanced, requestId, uid, origin, provider: selection.provider.id, stage: 'outfit_provider_capability',
    });
  }

  if (enhanced) {
    const proposal = describePlan(plan, personDataUri, body.intentText ?? '', body.replacementIntent);
    const problem = proposal.invalid ?? (!proposal.intent ? 'invalid_garment_input' : null);
    if (problem) return json({ requestId, status: 'failed',
      error: { code: problem, retryable: false, recovery: recovery(problem) } }, 400);
    // Only a request that asks for a picture of this selection can be reviewed
    // for generation. A question, comparison or unclear change gets no proof.
    if (!GENERATING_INTENTS.has(String(proposal.intent?.action))) {
      return json({ requestId, status: 'needs_clarification', intelligence: proposal });
    }
    const key = deps.reviewKey?.();
    if (!key || key.length < 32) {
      return fail('feature_disabled', { enhanced, requestId, uid, origin, stage: 'review_unavailable' });
    }
    const now = Date.now();
    if (preview) {
      const reviewExpires = now + 120_000;
      const reviewProof = await bindReview(key, authUser.id, body, plan, selection.provider.id, reviewExpires);
      return json({ requestId, status: 'prepared', intelligence: proposal, reviewExpires, reviewProof });
    }
    const { reviewExpires, reviewProof } = body;
    if (typeof reviewExpires !== 'number' || !Number.isSafeInteger(reviewExpires) ||
        reviewExpires <= now || reviewExpires > now + 120_000 || typeof reviewProof !== 'string' ||
        !(await bindReview(key, authUser.id, body, plan, selection.provider.id, reviewExpires, reviewProof))) {
      return fail('invalid_garment_input', { enhanced, requestId, uid, origin, stage: 'review_changed' });
    }
    // Only the existing success responses include extras, including receipt recovery.
    plan.responseExtras.intelligence = resultContext(proposal);
  }

  // -- 8b. INT-KPLUS-007: entitlement must be CURRENT at the paid boundary ----
  //
  // The check at step 5 is separated from the provider call by the feature
  // config read, eligibility, person-input parsing and provider resolution. K+
  // can lapse or be revoked in that window, and the thing on the other side of
  // it costs money. Re-read the canonical authority immediately before spending.
  // Anything other than a definite 'active' -- expired, revoked, missing, or
  // unreadable -- means NO provider work.
  const entitlementAtBoundary = await deps.resolveVtoEntitlement(authUser.id);
  if (entitlementAtBoundary.state === 'unknown') {
    return fail('authorization_failed', {
      enhanced, requestId, uid, origin, stage: 'entitlement_recheck',
    });
  }
  if (entitlementAtBoundary.state !== 'active') {
    return fail('entitlement_required', {
      enhanced, requestId, uid, origin, stage: 'entitlement_recheck',
    });
  }

  // -- 8c. SEC-KPLUS-004: reserve exactly one paid generation ----------------
  //
  // The identity is built from the actor, the canonical garment/product, a
  // DIGEST of the person input (never its bytes) and the caller's request
  // generation. Two rapid taps collapse to one paid job; an explicit user Retry
  // carries a new generation and is honoured.
  const idempotencyKey = await buildVtoIdempotencyKey({
    userId: authUser.id,
    productRef: plan.idempotencyProductRef,
    garmentImageUrl: plan.idempotencyMedia,
    personDataUri,
    requestGeneration: typeof body.requestGeneration === 'string' ? body.requestGeneration : null,
  });
  const reservation = await deps.reserveVtoGeneration(authUser.id, idempotencyKey);
  if (reservation.outcome === 'unavailable') {
    // Cannot account for the spend -> do not spend. Fail closed.
    return fail('authorization_failed', {
      enhanced, requestId, uid, origin, stage: 'reservation_unavailable',
    });
  }
  if (reservation.outcome === 'quota_exceeded') {
    return fail('quota_exhausted', {
      enhanced, requestId, uid, origin, stage: 'reservation_quota',
    });
  }
  if (reservation.outcome === 'duplicate') {
    // A prior job for this exact intent is still in flight, or already
    // succeeded. Either way: no second paid call.
    logVtoEvent('vto_generate_duplicate_suppressed', {
      requestId,
      uid,
      origin,
      priorStatus: reservation.priorStatus ?? 'unknown',
    });
    if (reservation.priorStatus === 'failed') {
      return fail('generation_failed', {
        enhanced, requestId, uid, origin, stage: 'prior_attempt_failed',
      });
    }
    // A prior accepted task may still be retrievable without a second paid
    // POST. Recover by provider task ID only, never by submitting the images
    // again. Terminal rows require no second settlement; an in-flight success
    // must atomically settle exactly its original attempt UUID.
    if (reservation.taskId && typeof selection.provider.recover === 'function') {
      const recoverController = new AbortController();
      const recoverTimer = setTimeout(() => recoverController.abort(), 12_000);
      let recovered;
      try {
        recovered = await selection.provider.recover(
          reservation.taskId, { signal: recoverController.signal },
        );
      } catch {
        recovered = null;
      } finally {
        clearTimeout(recoverTimer);
      }
      if (recovered?.ok) {
        const checked = validateVtoResultMedia(recovered.media);
        if (checked.ok) {
          if (reservation.priorStatus === 'in_flight') {
            if (!reservation.attemptId ||
                !await deps.completeVtoGeneration(
                  authUser.id, idempotencyKey, 'succeeded',
                  selection.provider.id, reservation.attemptId,
                )) {
              return fail('authorization_failed', {
                enhanced, requestId, uid, origin, stage: 'recovered_settlement_unverified',
              });
            }
          }
          if (reservation.priorStatus === 'succeeded' ||
              reservation.priorStatus === 'in_flight') {
            logVtoEvent('vto_generate_succeeded', {
              requestId, uid, origin, provider: selection.provider.id,
              slot: plan.telemetrySlot, category: plan.telemetryCategory,
              latencyMs: 0, inputBucket: payloadBucket(personDataUri.length),
              outputBucket: dimensionBucket(checked.media.width, checked.media.height),
              outputBytes: checked.byteLength,
              billedUnits: checked.media.billedUnits ?? undefined,
            });
            return json({
              requestId, status: 'success',
              ...plan.responseExtras,
              provider: selection.provider.id,
              result: {
                dataUri: checked.media.dataUri, mediaType: checked.media.mediaType,
                width: checked.media.width, height: checked.media.height,
                isAiVisualization: true, latencyMs: 0,
              },
            });
          }
        }
      }
    }

    // A succeeded attempt is never dispatched twice. Results are ephemeral:
    // report that the prior receipt cannot be replayed, requiring a deliberate
    // new requestGeneration rather than a misleading endless in-flight UI.
    return fail(reservation.priorStatus === 'succeeded' ? 'result_unavailable' : 'request_in_flight', {
      enhanced, requestId, uid, origin,
      stage: reservation.priorStatus === 'succeeded'
        ? 'prior_success_result_not_replayable' : 'reservation_duplicate',
    });
  }

  if (reservation.outcome !== 'reserved' || !reservation.attemptId) {
    return fail('authorization_failed', {
      enhanced, requestId, uid, origin, stage: 'attempt_identity_unavailable',
    });
  }
  const attemptId = reservation.attemptId;

  logVtoEvent('vto_generate_start', {
    requestId,
    uid,
    origin,
    provider: selection.provider.id,
    slot: plan.telemetrySlot,
    category: plan.telemetryCategory,
    inputBucket: payloadBucket(personDataUri.length),
  });

  // -- 9. Generate, bounded --------------------------------------------------
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.generationTimeoutMs);
  const startedAt = Date.now();
  // B42 FIN-03: the provider task this request durably recorded, if any. It is
  // the result identity a duplicate recovery must have settled.
  const accepted: { taskId: string | null } = { taskId: null };
  let outcome;
  try {
    outcome = await selection.provider.generate(
      {
        personDataUri,
        garmentImageUrl: plan.garmentImageUrl,
        ...(plan.garmentDataUri !== undefined ? { garmentDataUri: plan.garmentDataUri } : {}),
        ...(plan.bottomGarment ? { bottomGarment: plan.bottomGarment } : {}),
        slot: plan.slot,
        canonicalCategory: plan.canonicalCategory,
      },
      {
        signal: controller.signal,
        onTaskAccepted: async (taskId) => {
          const recorded = await deps.recordVtoProviderTask(
            authUser.id, idempotencyKey, attemptId, taskId, selection.provider.id,
          );
          if (recorded) accepted.taskId = taskId;
          return recorded;
        },
      },
    );
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    // Settle so the actor's explicit Retry is not blocked by a lease it can no
    // longer influence. The attempt still counts against the daily cap: the
    // paid call was made, and counting only successes would let a failing
    // provider be retried without bound.
    const recorded = await deps.completeVtoGeneration(
      authUser.id, idempotencyKey, 'failed', selection.provider.id, attemptId, undefined, true,
    );
    if (!recorded) return fail('authorization_failed', {
      enhanced, requestId, uid, origin, stage: 'settlement_unverified_exception',
    });
    return fail(aborted ? 'provider_timeout' : 'generation_failed', {
      enhanced, requestId,
      uid,
      origin,
      provider: selection.provider.id,
      stage: 'generate',
      latencyMs: Date.now() - startedAt,
    });
  } finally {
    clearTimeout(timer);
  }
  const latencyMs = Date.now() - startedAt;

  if (!outcome.ok) {
    // VTO-QUOTA-003. An attempt is given back ONLY when the adapter can prove
    // the vendor never created a generation -- a gateway 401/403/429/5xx, or a
    // failure before the submit was sent. Absent or true means it stays
    // counted, so a vendor that accepted the job is still paid for out of the
    // daily cap and the unbounded-retry hole VTO-QUOTA-001 closed stays closed.
    const uncertain = outcome.billable !== false &&
      ['network_failure','provider_timeout','provider_unavailable','rate_limited',
       'cancelled','generation_failed'].includes(outcome.failure);
    const recorded = outcome.billable === false
      ? await deps.releaseVtoGeneration(
        authUser.id, idempotencyKey, selection.provider.id, attemptId,
      )
      : await deps.completeVtoGeneration(
        authUser.id, idempotencyKey, 'failed',
        selection.provider.id, attemptId, undefined, uncertain,
      );
    if (!recorded) return fail('authorization_failed', {
      enhanced, requestId, uid, origin, stage: 'settlement_unverified_failure',
    });
    return fail(outcome.failure, {
      enhanced, requestId,
      uid,
      origin,
      provider: selection.provider.id,
      stage: 'provider_outcome',
      retryAfterSeconds: outcome.retryAfterSeconds,
      // Adapter-authored, non-sensitive, server-log only. It is deliberately
      // NOT part of the response body.
      providerDetail: outcome.detail,
      latencyMs,
    });
  }

  // -- 10. A provider success is not yet a K Scan result ---------------------
  const validation = validateVtoResultMedia(outcome.media);
  if (!validation.ok) {
    const recorded = await deps.completeVtoGeneration(
      authUser.id, idempotencyKey, 'failed', selection.provider.id, attemptId,
    );
    if (!recorded) return fail('authorization_failed', {
      enhanced, requestId, uid, origin, stage: 'settlement_unverified_media',
    });
    return fail('invalid_output', {
      enhanced, requestId,
      uid,
      origin,
      provider: selection.provider.id,
      stage: 'result_validation',
      providerDetail: validation.detail,
      latencyMs,
    });
  }

  const completed = await deps.completeVtoGeneration(
    authUser.id, idempotencyKey, 'succeeded', selection.provider.id, attemptId,
  );
  // B42 FIN-03. A duplicate request may have recovered this same provider task
  // and settled THIS attempt `succeeded` first, so our own compare-and-set
  // correctly returns false. The paid result is valid and already counted
  // exactly once; report it instead of a false failure -- but only when the
  // authoritative row confirms this actor, key, attempt, `succeeded` and the
  // task this request recorded, and the entitlement is still current.
  // Anything else (unknown settlement, other attempt/actor/task, unreadable
  // row, uncertain or failed attempt, lapsed or revoked K+) stays fail-closed.
  if (!completed) {
    const settledByRecovery = accepted.taskId !== null &&
      await deps.isVtoAttemptSucceeded(authUser.id, idempotencyKey, attemptId, accepted.taskId);
    if (!settledByRecovery) {
      return fail('authorization_failed', {
        enhanced, requestId, uid, origin, stage: 'settlement_unverified_success',
      });
    }
    const entitlementAtResult = await deps.resolveVtoEntitlement(authUser.id);
    if (entitlementAtResult.state !== 'active') {
      return fail('authorization_failed', {
        enhanced, requestId, uid, origin, stage: 'recovered_settlement_entitlement',
      });
    }
  }

  logVtoEvent('vto_generate_succeeded', {
    requestId,
    uid,
    origin,
    provider: selection.provider.id,
    slot: plan.telemetrySlot,
    category: plan.telemetryCategory,
    latencyMs,
    inputBucket: payloadBucket(personDataUri.length),
    outputBucket: dimensionBucket(validation.media.width, validation.media.height),
    outputBytes: validation.byteLength,
    billedUnits: validation.media.billedUnits ?? undefined,
  });

  return json({
    requestId,
    status: 'success',
    ...plan.responseExtras,
    provider: selection.provider.id,
    result: {
      dataUri: validation.media.dataUri,
      mediaType: validation.media.mediaType,
      width: validation.media.width,
      height: validation.media.height,
      isAiVisualization: true,
      latencyMs,
    },
  });
}
