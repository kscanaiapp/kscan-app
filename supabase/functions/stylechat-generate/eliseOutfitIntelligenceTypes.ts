/**
 * Build 42 — Elise Advanced Outfit & Commerce Intelligence V1: contract types.
 *
 * Additive, versioned, default OFF. Nothing here replaces an existing contract:
 *   - garment roles are the Complete the Look taxonomy (eliseCompleteTheLook.ts);
 *   - actor relationships are the advice taxonomy (eliseAdviceTypes.ts);
 *   - VTO slots are the closed Studio slots (eliseVtoReplacementIntent.ts);
 *   - commerce products are referenced ONLY by the card number of this turn's
 *     server-held OC-01 payload (`commerceResults`). This contract never copies
 *     a title, merchant, URL, image, price or availability -- the existing
 *     product envelope stays the single authority for those.
 *
 * Every array and string has a bound (OUTFIT_INTELLIGENCE_LIMITS) and every
 * code is drawn from a closed vocabulary, so the payload can be validated
 * field-by-field before it leaves the server.
 */

import type { EliseActorRelationship } from './eliseAdviceTypes.ts';
import { ELISE_ADVICE_LIMITS } from './eliseAdviceTypes.ts';
import type { CompleteTheLookRole } from './eliseCompleteTheLook.ts';
import type { EliseVtoStudioSlot } from './eliseVtoReplacementIntent.ts';

export const ELISE_OUTFIT_INTELLIGENCE_CONTRACT_VERSION = 'elise_outfit_intelligence_v1';

/**
 * Request-header capability (x-kscan-client-capabilities). Only a client that
 * advertises it receives the structured payload; every other client gets the
 * pre-existing response shape.
 */
export const ELISE_OUTFIT_INTELLIGENCE_CLIENT_CAPABILITY = 'elise-outfit-intelligence-v1';

export const OUTFIT_INTELLIGENCE_LIMITS = {
  /** Existing multi-look ceiling; not raised by this campaign. */
  looks: ELISE_ADVICE_LIMITS.multiLookCount,
  /** Anchor + at most five further pieces. */
  componentsPerLook: 6,
  /** Existing reason/warning ceiling. */
  reasonCodes: ELISE_ADVICE_LIMITS.maxReasonCodes,
  /** Beam search width (states kept per role step). */
  beamWidth: 6,
  /** Owned candidates considered per role per beam state. */
  perRoleCandidates: 4,
  /** Hard cap on outfit combinations evaluated by the investment analysis. */
  investmentCombinationCap: 64,
  /** Verified product alternatives attached to one look (card references). */
  commerceAlternativesPerLook: 3,
  /** Prioritised gaps reported. */
  prioritizedGaps: 4,
  /** Largest card number the OC-01 contract can show. */
  maxCardNumber: 8,
  /** Bound for every free-standing string id. */
  idLength: 80,
} as const;

export type OutfitStrategy = 'wardrobe_first' | 'wardrobe_elevation' | 'style_discovery';

/**
 * How the look relates to the request. `as_requested` is the customer's own
 * direction; the others are the deliberate shifts Style Discovery may take.
 */
export type OutfitDirection =
  | 'as_requested'
  | 'tonal'
  | 'contrast'
  | 'elevated_formality'
  | 'relaxed_formality';

export type OutfitEvidenceStatus = 'complete' | 'partial' | 'insufficient' | 'unavailable';

/**
 * Where a component comes from. ONLY `owned` may be described as the
 * customer's own; `anchor` carries its own relationship separately.
 * `styling_concept` is a role-level idea, never a purchasable product.
 */
export type OutfitComponentSource =
  | 'anchor'
  | 'owned'
  | 'saved'
  | 'shared'
  | 'scanned'
  | 'styling_concept';

export type OutfitVtoStatus = 'renderable_slot' | 'not_renderable' | 'not_evaluated';

export interface OutfitComponent {
  role: CompleteTheLookRole;
  source: OutfitComponentSource;
  /** Authorized candidate id. Null for a styling concept. */
  candidateId: string | null;
  /** Server-authorized relationship of the candidate. Null for a concept. */
  relationship: EliseActorRelationship | null;
  vtoSlot: EliseVtoStudioSlot | null;
  vtoStatus: OutfitVtoStatus;
}

/** Qualitative fit band. Deliberately NOT a percentage (uncalibrated weights). */
export type OutfitFitBand = 'strong' | 'good' | 'tentative';

export type OutfitBudgetVerdict = 'yes' | 'no' | 'unknown';

export interface OutfitCommerceAlternative {
  /** 1-based card number in this turn's `commerceResults.products`. */
  cardNumber: number;
  fit: OutfitFitBand;
  withinBudget: OutfitBudgetVerdict;
  reasonCodes: string[];
}

export type OutfitCommerceStatus =
  | 'not_applicable'
  | 'not_requested'
  | 'ready'
  | 'empty'
  | 'unavailable'
  | 'role_mismatch'
  | 'none_within_budget';

export interface OutfitCost {
  status: 'no_purchase' | 'known' | 'unknown_price' | 'mixed_currency';
  /** Sum of LISTED merchandise prices only. Never a checkout total. */
  amount: number | null;
  currency: 'USD' | null;
  basis: 'listed_merchandise_prices';
}

export interface OutfitLook {
  lookId: string;
  strategy: OutfitStrategy;
  direction: OutfitDirection;
  components: OutfitComponent[];
  /** Required roles left unfilled. Suggestions to add, never ownership claims. */
  missingRoles: CompleteTheLookRole[];
  /** The single role Wardrobe Elevation proposes to buy. Null otherwise. */
  elevationRole: CompleteTheLookRole | null;
  commerceStatus: OutfitCommerceStatus;
  commerceAlternatives: OutfitCommerceAlternative[];
  stylingRationale: string[];
  warnings: string[];
  fit: OutfitFitBand;
  additionalPurchaseCost: OutfitCost;
  vtoEligibility: 'renderable' | 'partially_renderable' | 'not_renderable' | 'not_evaluated';
  evidenceStatus: OutfitEvidenceStatus;
  /** Stable signature (sorted component ids + concept roles) used for diversity. */
  signature: string;
}

export type OutfitGapClassification =
  | 'confirmed_gap'
  | 'outfit_gap'
  | 'potential_addition'
  | 'unknown';

export interface OutfitPrioritizedGap {
  role: CompleteTheLookRole;
  classification: OutfitGapClassification;
  /** Distinct reviewed owned pieces this role would pair with. */
  pairsWithOwnedCount: number;
  reasonCodes: string[];
}

export type WardrobeInvestmentVerdict =
  | 'strong_addition'
  | 'consider'
  | 'limited_fit'
  | 'skip_similar_owned'
  | 'insufficient_evidence';

export interface WardrobeInvestment {
  verdict: WardrobeInvestmentVerdict;
  /** Distinct validated outfits (anchor + reviewed owned pieces). Bounded. */
  compatibleOutfitCount: number;
  combinationsEvaluated: number;
  combinationCap: number;
  /** Reviewed owned pieces in the same role with a near colour. */
  similarOwnedCount: number;
  similarOwnedIds: string[];
  /** Gap codes this purchase would address (existing gap vocabulary). */
  gapsAddressed: string[];
  occasionCoverage: string[];
  recommendNoPurchase: boolean;
  /** Always true: counts describe the reviewed pieces, never the whole Closet. */
  boundedToReviewedPieces: true;
  evidenceStatus: OutfitEvidenceStatus;
  reasonCodes: string[];
}

export interface OutfitBudget {
  amount: number;
  currency: 'USD';
  scope: 'total' | 'per_item';
}

export type OutfitBudgetStatus = 'none' | 'parsed' | 'unsupported_currency';

/**
 * Validated styling requirement for the most valuable missing role. Only
 * `mandatory` values come from the customer's own words; `preferences` are
 * derived from evidence and are never presented as satisfied.
 */
export interface OutfitShoppingRequirement {
  role: CompleteTheLookRole;
  /** OC-01 planner vocabulary (PLANNER_ITEM_TYPES). */
  plannerItemType: 'outerwear' | 'dress' | 'pants' | 'top' | 'footwear' | 'accessory';
  mandatory: { color: string | null };
  preferences: { colorFamilies: string[]; formality: string | null };
  reasonCodes: string[];
}

export type OutfitRequestMode = 'balanced' | 'owned_only' | 'shopping_only';

export interface EliseOutfitIntelligence {
  contractVersion: typeof ELISE_OUTFIT_INTELLIGENCE_CONTRACT_VERSION;
  requestMode: OutfitRequestMode;
  wardrobeEvidence: 'available' | 'empty' | 'unavailable';
  looks: OutfitLook[];
  /** False when a complete owned look already works: buying is optional. */
  purchaseNeeded: boolean;
  prioritizedGaps: OutfitPrioritizedGap[];
  wardrobeInvestment: WardrobeInvestment | null;
  shoppingRequirement: OutfitShoppingRequirement | null;
  budget: OutfitBudget | null;
  budgetStatus: OutfitBudgetStatus;
  vtoReadiness: {
    /** VTO never runs from a recommendation. */
    autoGenerate: false;
    requiresExplicitTryOn: true;
    renderableSlots: EliseVtoStudioSlot[];
  };
  evidenceStatus: OutfitEvidenceStatus;
}

/** Aggregate-only telemetry: counts, enums and booleans. Never item text. */
export interface OutfitIntelligenceTelemetry {
  lookCount: number;
  strategies: OutfitStrategy[];
  missingRoleCount: number;
  conceptComponentCount: number;
  investmentVerdict: WardrobeInvestmentVerdict | null;
  shoppingRequirementRole: CompleteTheLookRole | null;
  composeLatencyMs: number;
  statesEvaluated: number;
  evidenceStatus: OutfitEvidenceStatus;
  requestMode: OutfitRequestMode;
}
