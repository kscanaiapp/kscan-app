/**
 * Scanner Contextual Intelligence V2 — contract assembly, refinement
 * resolution and cross-feature handoff descriptors.
 *
 * This is the only module index.ts calls. Everything is gated by
 * SCANNER_CONTEXTUAL_INTELLIGENCE_V2_ENABLED (default OFF) at the call sites,
 * and every entry point here is FAIL-SAFE: an exception or an oversized result
 * leaves the existing response exactly as it was.
 *
 * Contract: `scannerContextualIntelligence` (contractVersion
 * scanner_contextual_intelligence_v2). Metadata only — never an image, a media
 * URL, a raw user id or a complete product record (offers are referenced by
 * their index in the existing `recommendedProducts` array and their id).
 *
 * Financial controls (tested):
 *   - Building the contract makes no network, model or provider call.
 *   - A refinement reuses the signed scan context: no image, no Gemini call.
 *     It runs the existing MODE B commerce path exactly once, under the
 *     existing auth, durable quota and provider limits.
 *   - A malformed, stale, cross-actor or uninterpretable refinement is answered
 *     before any provider call. It is resolved AFTER the existing MODE B spend
 *     boundary (auth, burst guard, durable quota, image rejection) because the
 *     governed B33-SEC-002 / P1-A order forbids parsing the body earlier, so
 *     it counts against the commerce_only bucket like any MODE B request.
 *   - Handoff descriptors never invoke Elise, VTO, Closet or Library.
 */
import {
  SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT,
  SCANNER_CONTEXTUAL_INTELLIGENCE_V2_VERSION,
  V2_LIMITS,
} from './contextualIntelligenceV2Config.ts';
import { type AttributeObservation, extractGarmentAttributesV2, type GarmentAttributesV2, sanitizeFreeText } from './fashionAttributesV2.ts';
import { buildOutfitContextV2, type OutfitContextV2, type OutfitGarmentInput } from './outfitContextV2.ts';
import {
  buildInitialDiscoveryIntent,
  buildRefinementPlan,
  type DiscoveryIntentV2,
  parseRefinementRequest,
  REFINEMENT_ACTIONS,
  type RefinementPlan,
  toContextIdentification,
} from './discoveryIntentV2.ts';
import {
  explainProducts,
  type MatchExplanation,
  rankRefinedProducts,
  type RefinementRankingSummary,
  type ResultGroup,
  targetFromAttributes,
} from './attributeRankingV2.ts';
import {
  actorDigest,
  CONTEXT_TOKEN_VERSION,
  type ContextTokenPayload,
  deriveContextSigningKey,
  signContextToken,
  verifyContextToken,
} from './scanContextTokenV2.ts';
import type { MatchConfidenceContext } from './matchConfidence.ts';

type EnvGet = (key: string) => string | undefined;

export type RefinementCapability = {
  action: typeof REFINEMENT_ACTIONS[number];
  available: boolean;
  reason?: 'sign_in_required' | 'context_signing_unavailable' | 'brand_not_established' | 'commerce_refinement_unavailable' | 'insufficient_recognition';
};

export type HandoffDescriptors = {
  elise: {
    available: boolean;
    autoInvoke: false;
    requiresExplicitAction: true;
    includesImage: false;
    context: {
      category: string | null;
      garmentType: string | null;
      keyAttributes: Array<Pick<AttributeObservation, 'group' | 'value' | 'evidence'>>;
      brandStatus: string;
      outfitRoles: string[];
    };
  };
  outfitReconstruction: {
    available: boolean;
    autoInvoke: false;
    requiresExplicitAction: true;
    componentRefs: string[];
    visualAnchor: string | null;
  };
  vto: {
    available: boolean;
    autoGenerate: false;
    requiresExplicitAction: true;
    requiresProductReference: true;
    eligibilityAuthority: 'vto-generate';
    garmentCategory: string | null;
  };
  closet: { available: boolean; ownershipAsserted: false; requiresExplicitSave: true };
  library: { available: boolean; includesImage: false; requiresExplicitSave: true };
};

export type ScannerContextualIntelligenceV2 = {
  contractVersion: typeof SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT;
  version: typeof SCANNER_CONTEXTUAL_INTELLIGENCE_V2_VERSION;
  inputSource: 'image' | 'text';
  selectedGarment: {
    reference: { scanId: string | null; candidateId: string | null };
    category: string | null;
    garmentType: string | null;
    attributes: AttributeObservation[];
    unknownGroups: string[];
    brand: GarmentAttributesV2['brand'];
    captureQuality: GarmentAttributesV2['captureQuality'];
    evidenceStatus: GarmentAttributesV2['evidenceStatus'];
  };
  outfitContext: OutfitContextV2 | null;
  discoveryIntent: DiscoveryIntentV2;
  matchExplanations: MatchExplanation[];
  resultGroups: ResultGroup[];
  refinementCapabilities: RefinementCapability[];
  refinementContext: { token: string; expiresAt: string } | null;
  handoffs: HandoffDescriptors;
  evidenceStatus: 'sufficient' | 'partial' | 'insufficient';
};

export type BuildContextInput = {
  mode: 'image' | 'text';
  identification: unknown;
  customerText?: string;
  detectedGarments?: OutfitGarmentInput[] | null;
  selectedCandidateId?: string | null;
  recommendedProducts: unknown[];
  matchConfidence?: MatchConfidenceContext | null;
  scanId: string | null;
  actor: { userId: string | null; isAuthenticated: boolean; isAnonymous: boolean };
  /** False when the commerce_only route a refinement needs is not enabled. */
  refinementRouteAvailable: boolean;
  nowMs: number;
  envGet?: EnvGet;
};

const VTO_APPAREL_CATEGORIES = new Set(['outerwear', 'blazer', 'top', 'dress', 'pants']);

function capabilities(
  attrs: GarmentAttributesV2,
  issued: boolean,
  blocked: RefinementCapability['reason'] | null,
): RefinementCapability[] {
  return REFINEMENT_ACTIONS.map((action) => {
    if (!issued) return { action, available: false, reason: blocked ?? 'context_signing_unavailable' };
    if ((action === 'same_brand' || action === 'different_brand') && !(attrs.brand.established && attrs.brand.brand)) {
      return { action, available: false, reason: 'brand_not_established' };
    }
    return { action, available: true };
  });
}

function handoffs(attrs: GarmentAttributesV2, outfit: OutfitContextV2 | null): HandoffDescriptors {
  const rank = { customer_provided: 0, observed: 1, supported_inference: 2, verified_product_metadata: 3, tentative: 4 } as const;
  const keyAttributes = [...attrs.attributes]
    .filter((a) => a.group !== 'distinctive_detail')
    .sort((a, b) => rank[a.evidence] - rank[b.evidence])
    .slice(0, 8)
    .map(({ group, value, evidence }) => ({ group, value, evidence }));
  const hasGarment = attrs.category !== null;
  return {
    elise: {
      available: hasGarment,
      autoInvoke: false,
      requiresExplicitAction: true,
      includesImage: false,
      context: {
        category: attrs.category,
        garmentType: attrs.garmentType,
        keyAttributes,
        brandStatus: attrs.brand.status,
        outfitRoles: outfit ? [...new Set(outfit.components.map((c) => c.role))] : [],
      },
    },
    outfitReconstruction: {
      available: !!outfit && outfit.components.length >= 2,
      autoInvoke: false,
      requiresExplicitAction: true,
      componentRefs: outfit ? outfit.components.map((c) => c.candidateId) : [],
      visualAnchor: outfit?.visualAnchor ?? null,
    },
    vto: {
      available: hasGarment && VTO_APPAREL_CATEGORIES.has(attrs.category ?? ''),
      autoGenerate: false,
      requiresExplicitAction: true,
      requiresProductReference: true,
      eligibilityAuthority: 'vto-generate',
      garmentCategory: attrs.category,
    },
    closet: { available: hasGarment, ownershipAsserted: false, requiresExplicitSave: true },
    library: { available: hasGarment, includesImage: false, requiresExplicitSave: true },
  };
}

export async function buildScannerContextualIntelligenceV2(
  input: BuildContextInput,
): Promise<ScannerContextualIntelligenceV2> {
  const attrs = extractGarmentAttributesV2(input.identification, {
    inputMode: input.mode,
    customerText: input.customerText,
  });
  const selectedCandidateId = input.selectedCandidateId ? sanitizeFreeText(input.selectedCandidateId, 64) : null;
  const outfit = input.mode === 'image' && Array.isArray(input.detectedGarments) && input.detectedGarments.length > 0
    ? buildOutfitContextV2(input.detectedGarments, selectedCandidateId)
    : null;
  const target = targetFromAttributes(attrs);
  const explained = explainProducts(input.recommendedProducts ?? [], target, {
    matchConfidence: input.matchConfidence ?? null,
    scannedBrand: attrs.brand.established ? attrs.brand.brand : null,
  });

  // Refinement context: authenticated, non-anonymous actors only (the route a
  // refinement uses rejects everyone else anyway).
  let refinementContext: ScannerContextualIntelligenceV2['refinementContext'] = null;
  let blocked: RefinementCapability['reason'] | null = null;
  if (!input.refinementRouteAvailable) blocked = 'commerce_refinement_unavailable';
  else if (!input.actor.isAuthenticated || input.actor.isAnonymous || !input.actor.userId) blocked = 'sign_in_required';
  else if (!attrs.category) blocked = 'insufficient_recognition';
  else {
    const key = await deriveContextSigningKey(input.envGet);
    if (!key) blocked = 'context_signing_unavailable';
    else {
      const payload: ContextTokenPayload = {
        v: CONTEXT_TOKEN_VERSION,
        act: await actorDigest(input.actor.userId),
        sid: (sanitizeFreeText(input.scanId ?? '', 80) ?? '').replace(/[^A-Za-z0-9-]/g, '') || 'scan',
        cid: selectedCandidateId,
        iat: input.nowMs,
        exp: input.nowMs + V2_LIMITS.contextTokenTtlMs,
        mode: input.mode,
        idn: toContextIdentification(input.identification),
      };
      const token = await signContextToken(payload, key);
      if (token) refinementContext = { token, expiresAt: new Date(payload.exp).toISOString() };
      else blocked = 'context_signing_unavailable';
    }
  }

  const evidenceStatus = attrs.evidenceStatus;
  return {
    contractVersion: SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT,
    version: SCANNER_CONTEXTUAL_INTELLIGENCE_V2_VERSION,
    inputSource: input.mode,
    selectedGarment: {
      reference: { scanId: input.scanId ?? null, candidateId: selectedCandidateId },
      category: attrs.category,
      garmentType: attrs.garmentType,
      attributes: attrs.attributes,
      unknownGroups: attrs.unknownGroups,
      brand: attrs.brand,
      captureQuality: attrs.captureQuality,
      evidenceStatus: attrs.evidenceStatus,
    },
    outfitContext: outfit,
    discoveryIntent: buildInitialDiscoveryIntent(attrs),
    matchExplanations: explained.explanations,
    resultGroups: explained.groups,
    refinementCapabilities: capabilities(attrs, refinementContext !== null, blocked),
    refinementContext,
    handoffs: handoffs(attrs, outfit),
    evidenceStatus,
  };
}

/** JSON-safe and bounded, or null. */
function boundedJson(value: unknown): string | null {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    return new TextEncoder().encode(text).length <= V2_LIMITS.maxContractBytes ? text : null;
  } catch {
    return null;
  }
}

/**
 * Attach the V2 block to an already-built completed response. Returns the SAME
 * object reference unchanged when anything goes wrong, so V2 can never turn a
 * successful scan into a failure.
 */
export async function attachScannerContextualIntelligenceV2(
  response: Record<string, unknown>,
  input: BuildContextInput,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  try {
    if (!response || response.status !== 'completed') return response;
    const block = await buildScannerContextualIntelligenceV2(input);
    if (!boundedJson(block)) {
      console.warn('[scan-identify] scanner_contextual_v2 omitted reason=contract_bound');
      return response;
    }
    console.log(
      '[scan-identify] scanner_contextual_v2 mode=%s attrs=%d unknown=%d evidence=%s brand=%s components=%d explained=%d labels=%d groups=%d context=%s ms=%d',
      input.mode,
      block.selectedGarment.attributes.length,
      block.selectedGarment.unknownGroups.length,
      block.evidenceStatus,
      block.selectedGarment.brand.status,
      block.outfitContext?.components.length ?? 0,
      block.matchExplanations.length,
      block.matchExplanations.reduce((n, e) => n + e.labels.length, 0),
      block.resultGroups.length,
      block.refinementContext ? 'issued' : 'none',
      Date.now() - started,
    );
    return { ...response, scannerContextualIntelligence: block };
  } catch (err) {
    console.warn('[scan-identify] scanner_contextual_v2 omitted reason=%s', err instanceof Error ? err.name : 'error');
    return response;
  }
}

// ── Refinement ──────────────────────────────────────────────────────────────

export type ScannerRefinementEvidence = {
  identification: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  searchQueries?: string[];
  market?: { locale?: string | null; currency?: string | null; country?: string | null };
};

export type ScannerRefinementResolution =
  | {
    kind: 'plan';
    ok: true;
    plan: RefinementPlan;
    evidence: ScannerRefinementEvidence;
    contextExpiresAt: string;
  }
  | { kind: 'respond'; ok: false; httpStatus: number; body: Record<string, unknown> };

function marketOf(raw: unknown): ScannerRefinementEvidence['market'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 16) : null);
  return { locale: s(m.locale), currency: s(m.currency), country: s(m.country) };
}

function reject(reason: string, httpStatus = 400, extra: Record<string, unknown> = {}): ScannerRefinementResolution {
  console.warn('[scan-identify] scanner_refinement_v2 rejected reason=%s', reason);
  return {
    kind: 'respond',
    ok: false,
    httpStatus,
    body: {
      status: 'failed',
      error: 'refinement_invalid',
      reason,
      ...extra,
      purchaseOptions: [],
      recommendedProducts: [],
    },
  };
}

/**
 * Resolve `body.refinement` for an authenticated, non-anonymous actor. Called
 * after the MODE B spend boundary and before the provider call, so every
 * rejection and every clarification costs no provider or model spend.
 */
export async function resolveScannerRefinementV2(
  rawRefinement: unknown,
  input: { userId: string; nowMs: number; market?: unknown; envGet?: EnvGet },
): Promise<ScannerRefinementResolution> {
  if (!rawRefinement || typeof rawRefinement !== 'object' || Array.isArray(rawRefinement)) return reject('invalid_shape');
  const token = (rawRefinement as Record<string, unknown>).contextToken;
  const key = await deriveContextSigningKey(input.envGet);
  const verified = await verifyContextToken(token, { userId: input.userId, nowMs: input.nowMs, key });
  if (!verified.ok) {
    const status = verified.reason === 'actor_mismatch' ? 403 : verified.reason === 'signing_unavailable' ? 503 : 400;
    const rescan = verified.reason === 'expired_context' || verified.reason === 'unsupported_version';
    return reject(verified.reason, status, rescan ? { rescanRequired: true } : {});
  }
  const payload = verified.payload;
  const base = extractGarmentAttributesV2(payload.idn, { inputMode: payload.mode });
  const parsed = parseRefinementRequest(rawRefinement, { category: base.category });
  if (!parsed.ok) return reject(parsed.reason);
  if (parsed.clarification !== null && parsed.actions.length === 0) {
    console.log('[scan-identify] scanner_refinement_v2 clarification reason=%s', parsed.clarification);
    return {
      kind: 'respond',
      ok: false,
      httpStatus: 200,
      body: {
        status: 'needs_clarification',
        scannerRefinement: {
          contractVersion: SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT,
          status: 'needs_clarification',
          reason: parsed.clarification,
          contextPreserved: true,
          supportedActions: [...REFINEMENT_ACTIONS],
        },
        purchaseOptions: [],
        recommendedProducts: [],
      },
    };
  }
  const planned = buildRefinementPlan(payload.idn, payload.mode, parsed.actions);
  if (!planned.ok) return reject(planned.reason);
  return {
    kind: 'plan',
    ok: true,
    plan: planned.plan,
    evidence: {
      identification: planned.plan.refinedIdentification,
      searchQueries: planned.plan.refinedQuery ? [planned.plan.refinedQuery] : undefined,
      market: marketOf(input.market),
    },
    contextExpiresAt: new Date(payload.exp).toISOString(),
  };
}

export type ScannerRefinementBlock = {
  contractVersion: typeof SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT;
  status: 'applied';
  actions: RefinementPlan['actions'];
  preserved: RefinementPlan['preserved'];
  changed: RefinementPlan['changed'];
  relaxed: RefinementPlan['relaxed'];
  discoveryIntent: DiscoveryIntentV2;
  budget: RefinementPlan['budget'];
  sourcePreference: RefinementPlan['sourcePreference'];
  brandRequirement: RefinementPlan['brandRequirement'];
  reusedScanContext: true;
  visualRecognitionRepeated: false;
  ranking: RefinementRankingSummary | null;
  matchExplanations: MatchExplanation[];
  resultGroups: ResultGroup[];
  contextExpiresAt: string;
};

function blockFor(
  plan: RefinementPlan,
  contextExpiresAt: string,
  ranking: RefinementRankingSummary | null,
  explanations: MatchExplanation[],
  groups: ResultGroup[],
): ScannerRefinementBlock {
  return {
    contractVersion: SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT,
    status: 'applied',
    actions: plan.actions,
    preserved: plan.preserved,
    changed: plan.changed,
    relaxed: plan.relaxed,
    discoveryIntent: plan.intent,
    budget: plan.budget,
    sourcePreference: plan.sourcePreference,
    brandRequirement: plan.brandRequirement,
    reusedScanContext: true,
    visualRecognitionRepeated: false,
    ranking,
    matchExplanations: explanations,
    resultGroups: groups,
    contextExpiresAt,
  };
}

/** Apply the plan to the offers the existing pipeline returned. Fail-safe. */
export function applyScannerRefinementRankingV2<T>(
  products: T[],
  resolution: Extract<ScannerRefinementResolution, { kind: 'plan' }>,
): { products: T[]; block: ScannerRefinementBlock } {
  try {
    const ranked = rankRefinedProducts(products, resolution.plan);
    console.log(
      '[scan-identify] scanner_refinement_v2 applied actions=%s in=%d out=%d dup=%d excluded=%d unverified=%d',
      resolution.plan.actions.map((a) => a.action).join('+'),
      ranked.summary.inputCount,
      ranked.summary.returnedCount,
      ranked.summary.removedDuplicateListings,
      Object.values(ranked.summary.excluded).reduce((a, b) => a + b, 0),
      ranked.summary.unverifiedConstraintCount,
    );
    return {
      products: ranked.products,
      block: blockFor(resolution.plan, resolution.contextExpiresAt, ranked.summary, ranked.explanations, ranked.groups),
    };
  } catch (err) {
    console.warn('[scan-identify] scanner_refinement_v2 ranking_skipped reason=%s', err instanceof Error ? err.name : 'error');
    return { products, block: blockFor(resolution.plan, resolution.contextExpiresAt, null, [], []) };
  }
}

/** Block for a refinement whose commerce attempt produced no offers. */
export function describeScannerRefinementWithoutResultsV2(
  resolution: Extract<ScannerRefinementResolution, { kind: 'plan' }>,
): ScannerRefinementBlock {
  return blockFor(resolution.plan, resolution.contextExpiresAt, null, [], []);
}
