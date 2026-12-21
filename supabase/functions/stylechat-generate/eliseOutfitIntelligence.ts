/**
 * Build 42 — Elise Advanced Outfit & Commerce Intelligence V1: orchestration,
 * contract validation and grounding.
 *
 * Runs INSIDE the existing advice pipeline, on the same actor-authorized
 * shortlist, after the existing scorer, gap analysis, purchase advice and
 * Complete the Look. It adds no model call, provider call, storage or
 * reservation. Flag off (ELISE_ADVANCED_OUTFIT_INTELLIGENCE_V1_ENABLED) ->
 * this module is never called and every existing payload, prompt and provider
 * request count is unchanged.
 *
 * Server authority: every component id comes from the authorized shortlist,
 * every relationship from retrieval, every product from this turn's verified
 * OC-01 card numbers. The model only ever sees closed codes, ids and roles
 * here, and is told to explain -- never to author -- the structure.
 */

import type {
  EliseAdviceIntent,
  EliseClosetCensus,
  EliseFocusedItem,
  EliseScoredCandidate,
  EliseWardrobeCandidate,
  EliseWardrobeGap,
} from './eliseAdviceTypes.ts';
import type { ClientCommerceResults } from './eliseCommerceTools.ts';
import { type CompleteTheLookRole, KNOWN_ROLES, ROLE_CODE } from './eliseCompleteTheLook.ts';
import {
  asOutfitRole,
  chooseDiscoveryDirection,
  composeOutfit,
  type ComposeResult,
  evidenceStatusFor,
  ownedPool,
  type OutfitScoringContext,
  prioritizeOutfitGaps,
  readOutfitCustomerConstraints,
  signatureDistance,
  toComponent,
} from './eliseOutfitComposition.ts';
import {
  deriveOutfitShoppingRequirement,
  outfitPurchaseCost,
  rankCommerceForOutfit,
} from './eliseOutfitCommerceRanking.ts';
import {
  ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY,
  ELISE_OUTFIT_INTELLIGENCE_CONTRACT_VERSION,
  type EliseOutfitIntelligence,
  type OutfitDirection,
  type OutfitIntelligenceTelemetry,
  type OutfitLook,
  OUTFIT_INTELLIGENCE_LIMITS,
  type OutfitStrategy,
} from './eliseOutfitIntelligenceTypes.ts';
import { analyzeWardrobeInvestment, isWardrobeInvestmentRequest, readOutfitBudget } from './eliseWardrobeInvestment.ts';

/** Intents this capability serves. Everything else keeps existing behaviour. */
const OUTFIT_INTENTS = new Set<EliseAdviceIntent>([
  'build_outfit',
  'multi_look_generation',
  'occasion_fit',
  'purchase_advice',
  'wardrobe_gap',
  'style_current_item',
]);

/**
 * An explicit outfit request can be classified as another advice intent by the
 * existing classifier ("build an outfit with this using only clothes I already
 * own" -> find_owned_alternative). The outfit layer is additive, so it also
 * runs for an explicit outfit/look request; the existing intent is unchanged.
 */
const OUTFIT_REQUEST =
  /\b(?:outfits?|looks?|put\s+(?:together|an?\s+outfit)|what\s+(?:should\s+i\s+wear|to\s+wear|goes\s+with)|style\s+(?:this|it|my|these))\b/i;

export function outfitIntelligenceApplies(intent: EliseAdviceIntent, message: string): boolean {
  return OUTFIT_INTENTS.has(intent) || isWardrobeInvestmentRequest(message) ||
    (typeof message === 'string' && OUTFIT_REQUEST.test(message.slice(0, 600)));
}

export function clientAdvertisesOutfitIntelligence(header: string | null): boolean {
  if (typeof header !== 'string' || header.length > 256) return false;
  return header.split(',').map((c) => c.trim()).some((c) => c === ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY);
}

export interface OutfitIntelligenceBuild {
  result: EliseOutfitIntelligence;
  telemetry: OutfitIntelligenceTelemetry;
  /** Server-side only: what the post-commerce step needs. Never serialized. */
  internal: {
    elevationPieces: EliseWardrobeCandidate[];
    ownedIds: Set<string>;
    authorizedIds: Set<string>;
  };
}

function lookFromCompose(input: {
  index: number;
  strategy: OutfitStrategy;
  direction: OutfitDirection;
  composed: ComposeResult;
  anchor: EliseWardrobeCandidate | null;
  elevationRole: CompleteTheLookRole | null;
  wardrobeUnavailable: boolean;
}): OutfitLook {
  const components = input.composed.pieces.map((p) =>
    toComponent(p.role, p.candidate, p.candidate && p.candidate === input.anchor ? 'anchor' : undefined)
  );
  const renderable = components.filter((c) => c.vtoStatus === 'renderable_slot').length;
  const purchaseSlots = components.filter((c) => c.source === 'styling_concept').length;
  return {
    lookId: `outfit_${input.index + 1}`,
    strategy: input.strategy,
    direction: input.direction,
    components: components.slice(0, OUTFIT_INTELLIGENCE_LIMITS.componentsPerLook),
    missingRoles: input.composed.missingRoles,
    elevationRole: input.elevationRole,
    commerceStatus: input.strategy === 'wardrobe_elevation' ? 'not_requested' : 'not_applicable',
    commerceAlternatives: [],
    stylingRationale: input.composed.evaluation.rationale,
    warnings: input.composed.evaluation.warnings,
    fit: input.composed.evaluation.band,
    additionalPurchaseCost: outfitPurchaseCost({ purchaseSlots, topListedPrice: null, topPriceStatus: 'none' }),
    vtoEligibility: renderable === 0
      ? 'not_renderable'
      : renderable === components.length
      ? 'renderable'
      : 'partially_renderable',
    evidenceStatus: evidenceStatusFor({
      wardrobeUnavailable: input.wardrobeUnavailable,
      evaluation: input.composed.evaluation,
      missingCount: input.composed.missingRoles.length,
    }),
    signature: input.composed.signature.slice(0, 400),
  };
}

/**
 * Build the outfit intelligence for one turn. Returns null when the intent is
 * not an outfit intent (existing behaviour stands) or when no structurally
 * valid outfit can be formed at all.
 */
export function buildOutfitIntelligence(input: {
  intent: EliseAdviceIntent;
  message: string;
  focused: EliseFocusedItem;
  shortlist: EliseScoredCandidate[];
  wardrobeGap: EliseWardrobeGap | null;
  census: EliseClosetCensus | null;
  partialFailure: boolean;
  inventoryCount: number;
  closetRetrievalRan: boolean;
  occasionTokens: string[];
  seasonTokens: string[];
  signatureStyleTokens: string[];
}): OutfitIntelligenceBuild | null {
  if (!outfitIntelligenceApplies(input.intent, input.message)) return null;
  const started = Date.now();
  const constraints = readOutfitCustomerConstraints(input.message);
  const ctx: OutfitScoringContext = {
    occasionTokens: input.occasionTokens,
    seasonTokens: input.seasonTokens,
    signatureStyleTokens: input.signatureStyleTokens,
    constraints,
  };
  const { budget, status: budgetStatus } = readOutfitBudget(input.message);

  // Failed retrieval is UNAVAILABLE evidence, never an empty Closet.
  const wardrobeUnavailable = !input.closetRetrievalRan || (input.partialFailure && input.inventoryCount === 0);
  const owned = ownedPool(input.shortlist, input.focused);
  const wardrobeEvidence: EliseOutfitIntelligence['wardrobeEvidence'] = wardrobeUnavailable
    ? 'unavailable'
    : owned.length === 0
    ? 'empty'
    : 'available';

  // An ambiguous text match resolved no single item; never compose around a guess.
  const anchorCandidate =
    input.focused.resolution === 'closet_text_ambiguous' ? null : input.focused.candidate ?? null;
  const anchorRole = asOutfitRole(anchorCandidate?.layeringRole);
  const anchor = anchorRole ? anchorCandidate : null;

  const shoppingAllowed =
    constraints.requestMode !== 'owned_only' &&
    !/\b(?:without\s+buying|no\s+shopping)\b/i.test(input.message);
  let statesEvaluated = 0;
  const looks: OutfitLook[] = [];

  // ── Strategy 1: Wardrobe First ──
  let wardrobeFirst: ComposeResult | null = null;
  if (constraints.requestMode !== 'shopping_only' && wardrobeEvidence === 'available') {
    wardrobeFirst = composeOutfit({
      anchor,
      anchorRole,
      pool: owned,
      ctx,
      conceptsForMissing: false,
      direction: 'as_requested',
    });
    statesEvaluated += wardrobeFirst?.statesEvaluated ?? 0;
    // A wardrobe-first look must actually use the wardrobe.
    if (wardrobeFirst && wardrobeFirst.pieces.some((p) => p.candidate && p.candidate.actorRelationship === 'owned' && p.candidate !== anchor)) {
      looks.push(lookFromCompose({
        index: looks.length,
        strategy: 'wardrobe_first',
        direction: 'as_requested',
        composed: wardrobeFirst,
        anchor,
        elevationRole: null,
        wardrobeUnavailable,
      }));
    } else {
      wardrobeFirst = null;
    }
  }

  // ── Gap prioritisation (G) ──
  const candidateGapRoles: CompleteTheLookRole[] = [
    ...(wardrobeFirst?.missingRoles ?? []),
    ...((input.wardrobeGap?.gapCodes ?? [])
      .map((code) => (Object.keys(ROLE_CODE) as CompleteTheLookRole[]).find((r) => ROLE_CODE[r].code === code))
      .filter((r): r is CompleteTheLookRole => Boolean(r) && r !== anchorRole)),
  ];
  const prioritizedGaps = prioritizeOutfitGaps({
    candidateRoles: candidateGapRoles,
    wardrobeFirstMissing: wardrobeFirst?.missingRoles ?? [],
    ownedPool: owned,
    census: input.census,
    wardrobeUnavailable,
    message: input.message,
  });

  // ── Strategy 2: Wardrobe Elevation ──
  let elevationPieces: EliseWardrobeCandidate[] = [];
  let shoppingRequirement: EliseOutfitIntelligence['shoppingRequirement'] = null;
  if (shoppingAllowed && wardrobeFirst) {
    const elevationRole = prioritizedGaps.find((g) => wardrobeFirst!.missingRoles.includes(g.role))?.role ?? null;
    if (elevationRole) {
      // Same owned pieces, with the single most valuable missing role proposed as a purchase.
      const pieces = [...wardrobeFirst.pieces, { role: elevationRole, candidate: null }];
      const composed: ComposeResult = {
        ...wardrobeFirst,
        pieces,
        missingRoles: wardrobeFirst.missingRoles.filter((r) => r !== elevationRole),
        conceptRoles: [elevationRole],
        signature: `${wardrobeFirst.signature}|concept:${elevationRole}`,
      };
      looks.push(lookFromCompose({
        index: looks.length,
        strategy: 'wardrobe_elevation',
        direction: 'as_requested',
        composed,
        anchor,
        elevationRole,
        wardrobeUnavailable,
      }));
      elevationPieces = wardrobeFirst.pieces.map((p) => p.candidate).filter((c): c is EliseWardrobeCandidate => Boolean(c));
      shoppingRequirement = deriveOutfitShoppingRequirement({
        role: elevationRole,
        anchor,
        ownedComponents: elevationPieces.filter((c) => c !== anchor),
        constraints,
      });
    }
  }
  // Shopping-only, or no usable wardrobe: the purchase requirement comes from the anchor itself.
  if (shoppingAllowed && !shoppingRequirement && (constraints.requestMode === 'shopping_only' || wardrobeEvidence !== 'available') && anchorRole) {
    const role = prioritizedGaps[0]?.role ?? null;
    const fallbackRole = role ?? (anchorRole === 'bottom' ? 'base' : anchorRole === 'shoe' ? 'bottom' : 'bottom');
    if (fallbackRole !== anchorRole) {
      shoppingRequirement = deriveOutfitShoppingRequirement({
        role: fallbackRole,
        anchor,
        ownedComponents: [],
        constraints,
      });
      elevationPieces = anchor ? [anchor] : [];
    }
  }

  // ── Strategy 3: Style Discovery ──
  if (looks.length < OUTFIT_INTELLIGENCE_LIMITS.looks) {
    const direction = wardrobeFirst ? chooseDiscoveryDirection(wardrobeFirst.pieces) : 'as_requested';
    const discoveryPool = constraints.requestMode === 'owned_only'
      ? owned
      : input.shortlist.filter(
        (s) =>
          ['owned', 'saved', 'shared'].includes(s.candidate.actorRelationship) &&
          s.candidate.candidateId !== anchor?.candidateId &&
          asOutfitRole(s.candidate.layeringRole) !== null,
      );
    const discovery = composeOutfit({
      anchor,
      anchorRole,
      pool: discoveryPool,
      ctx,
      // Owned-only requests never receive unowned concepts.
      conceptsForMissing: constraints.requestMode !== 'owned_only',
      direction,
      avoidSignatures: looks.map((l) => l.signature),
    });
    statesEvaluated += discovery?.statesEvaluated ?? 0;
    const distinct = discovery &&
      looks.every((l) => signatureDistance(l.signature, discovery.signature) >= 0.5) &&
      discovery.pieces.some((p) => p.candidate !== anchor);
    if (discovery && distinct) {
      looks.push(lookFromCompose({
        index: looks.length,
        strategy: 'style_discovery',
        direction: wardrobeFirst ? direction : 'as_requested',
        composed: discovery,
        anchor,
        elevationRole: null,
        wardrobeUnavailable,
      }));
    }
  }

  // ── Wardrobe investment (F) ──
  const investmentApplies =
    input.intent === 'purchase_advice' ||
    isWardrobeInvestmentRequest(input.message) ||
    (anchorCandidate !== null && anchorCandidate.actorRelationship !== 'owned' && input.intent === 'wardrobe_gap');
  const wardrobeInvestment = investmentApplies
    ? analyzeWardrobeInvestment({
      focused: input.focused,
      shortlist: input.shortlist,
      wardrobeGap: input.wardrobeGap,
      wardrobeUnavailable,
      ctx,
    })
    : null;

  if (!looks.length && !wardrobeInvestment && !shoppingRequirement) return null;

  const first = looks.find((l) => l.strategy === 'wardrobe_first') ?? null;
  // A look built around an item the customer does not own still requires buying
  // that item, so "no purchase needed" is only ever said about owned looks.
  const anchorOwned = !anchor || anchor.actorRelationship === 'owned';
  const purchaseNeeded = !(anchorOwned && first && first.missingRoles.length === 0 && first.fit !== 'tentative');
  const renderableSlots = [...new Set(
    looks.flatMap((l) => l.components.filter((c) => c.vtoStatus === 'renderable_slot').map((c) => c.vtoSlot!)),
  )];
  const overallEvidence = wardrobeUnavailable
    ? 'unavailable'
    : looks.length === 0
    ? 'insufficient'
    : looks.every((l) => l.evidenceStatus === 'complete')
    ? 'complete'
    : 'partial';

  const result: EliseOutfitIntelligence = {
    contractVersion: ELISE_OUTFIT_INTELLIGENCE_CONTRACT_VERSION,
    requestMode: constraints.requestMode,
    wardrobeEvidence,
    looks: looks.slice(0, OUTFIT_INTELLIGENCE_LIMITS.looks).map((l, i) => ({ ...l, lookId: `outfit_${i + 1}` })),
    purchaseNeeded,
    prioritizedGaps,
    wardrobeInvestment,
    shoppingRequirement,
    budget,
    budgetStatus,
    vtoReadiness: { autoGenerate: false, requiresExplicitTryOn: true, renderableSlots },
    evidenceStatus: overallEvidence,
  };

  const authorizedIds = new Set(input.shortlist.map((s) => s.candidate.candidateId));
  if (input.focused.candidate) authorizedIds.add(input.focused.candidate.candidateId);
  const ownedIds = new Set(
    input.shortlist.filter((s) => s.candidate.actorRelationship === 'owned').map((s) => s.candidate.candidateId),
  );
  if (input.focused.candidate?.actorRelationship === 'owned') ownedIds.add(input.focused.candidate.candidateId);

  return {
    result,
    telemetry: {
      lookCount: result.looks.length,
      strategies: result.looks.map((l) => l.strategy),
      missingRoleCount: result.looks.reduce((n, l) => n + l.missingRoles.length, 0),
      conceptComponentCount: result.looks.reduce(
        (n, l) => n + l.components.filter((c) => c.source === 'styling_concept').length,
        0,
      ),
      investmentVerdict: wardrobeInvestment?.verdict ?? null,
      shoppingRequirementRole: shoppingRequirement?.role ?? null,
      composeLatencyMs: Date.now() - started,
      statesEvaluated,
      evidenceStatus: result.evidenceStatus,
      requestMode: result.requestMode,
    },
    internal: { elevationPieces, ownedIds, authorizedIds },
  };
}

/**
 * Post-commerce step: rank THIS turn's verified OC-01 cards for the elevation
 * look (or, with no elevation look, for the shopping requirement). Returns a
 * new object; never mutates the OC-01 payload.
 */
export function attachOutfitCommerce(
  build: OutfitIntelligenceBuild,
  commerce: { results: ClientCommerceResults | null; plannedItemType: string | null; budgetUsd: number | null },
): EliseOutfitIntelligence {
  const result = build.result;
  const requirement = result.shoppingRequirement;
  if (!requirement) return result;
  // The planner's validated budget (customer words, USD) wins over our parse when present.
  const budget = commerce.budgetUsd !== null && commerce.budgetUsd > 0
    ? { amount: commerce.budgetUsd, currency: 'USD' as const, scope: result.budget?.scope ?? 'per_item' as const }
    : result.budget;
  const ranked = rankCommerceForOutfit({
    results: commerce.results,
    plannedItemType: commerce.plannedItemType,
    role: requirement.role,
    outfitPieces: build.internal.elevationPieces,
    requirement,
    budget,
  });
  const looks = result.looks.map((look) => {
    if (look.strategy !== 'wardrobe_elevation' || look.elevationRole !== requirement.role) return look;
    return {
      ...look,
      commerceStatus: ranked.status,
      commerceAlternatives: ranked.alternatives,
      additionalPurchaseCost: outfitPurchaseCost({
        purchaseSlots: 1,
        topListedPrice: ranked.topListedPrice,
        topPriceStatus: ranked.topPriceStatus === 'none' ? 'unknown_price' : ranked.topPriceStatus,
      }),
    };
  });
  return { ...result, budget, looks };
}

// ── Contract validation (closed schema, authorized evidence) ────────────────

const LOOK_KEYS = new Set([
  'lookId', 'strategy', 'direction', 'components', 'missingRoles', 'elevationRole', 'commerceStatus',
  'commerceAlternatives', 'stylingRationale', 'warnings', 'fit', 'additionalPurchaseCost', 'vtoEligibility',
  'evidenceStatus', 'signature',
]);
const TOP_KEYS = new Set([
  'contractVersion', 'requestMode', 'wardrobeEvidence', 'looks', 'purchaseNeeded', 'prioritizedGaps',
  'wardrobeInvestment', 'shoppingRequirement', 'budget', 'budgetStatus', 'vtoReadiness', 'evidenceStatus',
]);
const CODE = /^[a-z][a-z0-9_]{0,47}$/;

function codes(list: unknown, max: number): boolean {
  return Array.isArray(list) && list.length <= max && list.every((c) => typeof c === 'string' && CODE.test(c));
}

/**
 * Validate the payload against the closed contract AND the authorized
 * evidence of this turn. Any failure -> false, and the caller omits the
 * payload (the pre-existing response stands). Fails closed.
 */
export function validateOutfitIntelligence(
  value: EliseOutfitIntelligence,
  evidence: { ownedIds: Set<string>; authorizedIds: Set<string>; cardNumbers: Set<number> },
): { ok: true } | { ok: false; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason });
  if (!value || typeof value !== 'object') return fail('not_object');
  for (const key of Object.keys(value)) if (!TOP_KEYS.has(key)) return fail('unknown_top_key');
  if (value.contractVersion !== ELISE_OUTFIT_INTELLIGENCE_CONTRACT_VERSION) return fail('version');
  if (!Array.isArray(value.looks) || value.looks.length > OUTFIT_INTELLIGENCE_LIMITS.looks) return fail('looks_bound');
  if (value.vtoReadiness?.autoGenerate !== false || value.vtoReadiness?.requiresExplicitTryOn !== true) {
    return fail('vto_boundary');
  }
  const signatures = new Set<string>();
  for (const look of value.looks) {
    for (const key of Object.keys(look)) if (!LOOK_KEYS.has(key)) return fail('unknown_look_key');
    if (!Array.isArray(look.components) || look.components.length === 0 ||
      look.components.length > OUTFIT_INTELLIGENCE_LIMITS.componentsPerLook) return fail('components_bound');
    if (signatures.has(look.signature)) return fail('duplicate_look');
    signatures.add(look.signature);
    const seenIds = new Set<string>();
    for (const c of look.components) {
      if (!KNOWN_ROLES.has(c.role)) return fail('role');
      if (c.source === 'styling_concept') {
        if (c.candidateId !== null || c.relationship !== null) return fail('concept_with_identity');
        continue;
      }
      if (typeof c.candidateId !== 'string' || c.candidateId.length > OUTFIT_INTELLIGENCE_LIMITS.idLength) {
        return fail('component_id');
      }
      if (!evidence.authorizedIds.has(c.candidateId)) return fail('unauthorized_component');
      if (seenIds.has(c.candidateId)) return fail('duplicate_component');
      seenIds.add(c.candidateId);
      // Ownership is the server's word: an owned label must be backed by owned evidence,
      // and owned evidence may not be relabelled as anything that claims more.
      if (c.source === 'owned' && (!evidence.ownedIds.has(c.candidateId) || c.relationship !== 'owned')) {
        return fail('ownership_claim');
      }
      if (c.source !== 'owned' && c.source !== 'anchor' && c.relationship === 'owned') return fail('owned_mislabelled');
    }
    if (!codes(look.stylingRationale, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes)) return fail('rationale');
    if (!codes(look.warnings, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes)) return fail('warnings');
    if (!Array.isArray(look.missingRoles) || look.missingRoles.some((r) => !KNOWN_ROLES.has(r))) return fail('missing_roles');
    if (!Array.isArray(look.commerceAlternatives) ||
      look.commerceAlternatives.length > OUTFIT_INTELLIGENCE_LIMITS.commerceAlternativesPerLook) return fail('alternatives_bound');
    for (const alt of look.commerceAlternatives) {
      if (!evidence.cardNumbers.has(alt.cardNumber)) return fail('unknown_card');
      if (!codes(alt.reasonCodes, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes)) return fail('alt_codes');
    }
    if (look.commerceAlternatives.length && look.strategy !== 'wardrobe_elevation') return fail('alternatives_outside_elevation');
    const cost = look.additionalPurchaseCost;
    if (cost.status === 'known' && !(typeof cost.amount === 'number' && cost.amount > 0 && cost.currency === 'USD')) {
      return fail('cost');
    }
    if (cost.status !== 'known' && cost.status !== 'no_purchase' && cost.amount !== null) return fail('cost_unknown_amount');
  }
  if (!Array.isArray(value.prioritizedGaps) || value.prioritizedGaps.length > OUTFIT_INTELLIGENCE_LIMITS.prioritizedGaps) {
    return fail('gaps_bound');
  }
  const inv = value.wardrobeInvestment;
  if (inv) {
    if (inv.boundedToReviewedPieces !== true) return fail('investment_scope');
    if (inv.compatibleOutfitCount > inv.combinationsEvaluated || inv.combinationsEvaluated > inv.combinationCap) {
      return fail('investment_counts');
    }
    if (inv.similarOwnedIds.some((id) => !evidence.ownedIds.has(id))) return fail('investment_owned_ids');
  }
  return { ok: true };
}

// ── Grounding for the reasoning layer ─────────────────────────────────────────

const STRATEGY_LABEL: Record<OutfitStrategy, string> = {
  wardrobe_first: 'Shop your closet',
  wardrobe_elevation: 'Elevate with one addition',
  style_discovery: 'A new direction',
};

/**
 * Closed codes, ids and roles only. Titles already reach the prompt through
 * the authorized-candidate block under the existing escaping; nothing here can
 * carry product or item text.
 */
export function buildOutfitIntelligencePromptBlock(
  result: EliseOutfitIntelligence,
  escape: (value: string) => string,
): string {
  const lines: string[] = ['[OUTFIT INTELLIGENCE — GROUNDED]'];
  lines.push(
    `requestMode=${escape(result.requestMode)} wardrobeEvidence=${escape(result.wardrobeEvidence)} ` +
      `purchaseNeeded=${result.purchaseNeeded}`,
  );
  if (result.budget) {
    lines.push(`customerBudget=${result.budget.amount} USD scope=${escape(result.budget.scope)}`);
  } else if (result.budgetStatus === 'unsupported_currency') {
    lines.push('customerBudget=UNSUPPORTED_CURRENCY (do not convert currencies)');
  }
  for (const look of result.looks) {
    const parts = look.components.map((c) =>
      c.source === 'styling_concept'
        ? `${escape(c.role)}:CONCEPT`
        : `${escape(c.role)}:${escape(c.candidateId ?? '')}(${escape(c.source)})`
    );
    lines.push(
      `- ${escape(look.lookId)} strategy=${escape(STRATEGY_LABEL[look.strategy])} direction=${escape(look.direction)} ` +
        `fit=${escape(look.fit)} pieces=${parts.join(',')} missing=${escape(look.missingRoles.join(',') || 'none')} ` +
        `why=${escape(look.stylingRationale.join(',') || 'none')} cautions=${escape(look.warnings.join(',') || 'none')}`,
    );
  }
  if (result.prioritizedGaps.length) {
    lines.push(
      `priorityGaps=${result.prioritizedGaps.map((g) => `${escape(g.role)}:${escape(g.classification)}`).join(',')}`,
    );
  }
  if (result.wardrobeInvestment) {
    const inv = result.wardrobeInvestment;
    lines.push(
      `investment verdict=${escape(inv.verdict)} compatibleOutfits=${inv.compatibleOutfitCount} ` +
        `similarOwned=${inv.similarOwnedCount} recommendNoPurchase=${inv.recommendNoPurchase} scope=REVIEWED_PIECES_ONLY`,
    );
  }
  lines.push(
    'RULES:',
    '- Present at most these looks, in this order, named by their strategy label. Never invent another look.',
    '- Only pieces marked (owned) may be called the customer\'s own. (saved)/(shared)/(scanned) must be labelled as such.',
    '- CONCEPT pieces are styling ideas, not products: describe the kind of piece, never a brand, store, price or link.',
    '- missing roles are suggestions to add; unless priorityGaps says confirmed_gap for that role, never say the customer does not own one.',
    '- Explain WHY each look works using the why= codes in plain language. Do not quote scores or percentages.',
    '- If purchaseNeeded=false, say plainly that no purchase is needed for the first look.',
    '- compatibleOutfits counts only the pieces reviewed in this conversation; never present it as a whole-Closet total.',
    '- Do not state prices, totals, stock, shipping or discounts. Product facts appear only on the app\'s cards.',
    '- Try It On happens only when the customer taps it; never say an image is being generated.',
    '[/OUTFIT INTELLIGENCE — GROUNDED]',
  );
  return lines.join('\n');
}

/** Trusted addendum after OC-01: which cards suit the elevation look, by number only. */
export function buildOutfitCommerceAddendum(result: EliseOutfitIntelligence): string | null {
  const look = result.looks.find((l) => l.strategy === 'wardrobe_elevation');
  if (!look) return null;
  if (look.commerceStatus === 'ready' && look.commerceAlternatives.length) {
    const refs = look.commerceAlternatives.map((a) => `card ${a.cardNumber} (${a.fit})`).join(', ');
    return `Outfit fit (server-ranked, card numbers only): for ${look.lookId} the best-fitting shown products are ${refs}. ` +
      'Refer to them by card number; do not restate their prices or claim they are within budget unless a card shows the price.';
  }
  if (look.commerceStatus === 'none_within_budget') {
    return 'Outfit fit: none of the shown products has a listed price within the customer\'s stated budget. Say so plainly; do not name prices.';
  }
  return null;
}
