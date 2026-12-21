/**
 * Build 42 — Elise Advanced Outfit Intelligence V1: outfit-aware commerce
 * (Intelligence D, E, I, K).
 *
 * Two deterministic steps around the EXISTING OC-01 pipeline. Neither adds a
 * provider, a broker request, a planner call or a product field:
 *
 *   1. `deriveOutfitShoppingRequirement` turns the most valuable missing role
 *      into a validated requirement in the OC-01 planner vocabulary. It is
 *      offered to the single existing planner call as a bounded hint; the
 *      planner's closed schema and the server's parser stay authoritative,
 *      and shopping intent is still decided by the existing deterministic
 *      pre-filter. Only colours the CUSTOMER stated become mandatory;
 *      evidence-derived colours are preferences and are never claimed met.
 *
 *   2. `rankCommerceForOutfit` evaluates the verified products OC-01 already
 *      returned against the outfit. It REFERENCES cards by number and never
 *      reorders, removes or rewrites the `commerceResults` payload, whose card
 *      numbering backs the stored actor-scoped references ("compare 1 and 3").
 *      Hard eligibility (budget the customer set, verified price/currency)
 *      runs before soft scoring; an ineligible product can never be ranked in.
 *
 * Retailer neutrality: ranking reads ONLY the product title (garment, colour,
 * formality words) and the listed price. Merchant, source, destination kind
 * and ownership identity are never read, so commission, retailer and the
 * Black-owned discovery lane cannot move a product up or down.
 */

import type { EliseWardrobeCandidate } from './eliseAdviceTypes.ts';
import type { ClientCommerceResults, ClientProduct } from './eliseCommerceTools.ts';
import { scoreWardrobeCompatibility } from './eliseCompatibilityScoring.ts';
import type { CompleteTheLookRole } from './eliseCompleteTheLook.ts';
import { inferColorFamilies, inferLayeringRole } from './eliseFashionFeatures.ts';
import { asOutfitRole, type OutfitCustomerConstraints } from './eliseOutfitComposition.ts';
import {
  type OutfitBudget,
  type OutfitCommerceAlternative,
  type OutfitCommerceStatus,
  type OutfitCost,
  type OutfitFitBand,
  OUTFIT_INTELLIGENCE_LIMITS,
  type OutfitShoppingRequirement,
} from './eliseOutfitIntelligenceTypes.ts';

export const PLANNER_ITEM_TYPE_BY_ROLE: Record<CompleteTheLookRole, OutfitShoppingRequirement['plannerItemType']> = {
  base: 'top',
  mid: 'top',
  outer: 'outerwear',
  bottom: 'pants',
  shoe: 'footwear',
  one_piece: 'dress',
  accessory: 'accessory',
};

/** Planner item types that can satisfy a role (blazer is outerwear-family; bag an accessory). */
const ROLE_ACCEPTS_ITEM_TYPE: Record<CompleteTheLookRole, string[]> = {
  base: ['top'],
  mid: ['top'],
  outer: ['outerwear', 'blazer'],
  bottom: ['pants'],
  shoe: ['footwear'],
  one_piece: ['dress'],
  accessory: ['accessory', 'bag'],
};

export function itemTypeFillsRole(itemType: string | null | undefined, role: CompleteTheLookRole): boolean {
  return typeof itemType === 'string' && ROLE_ACCEPTS_ITEM_TYPE[role].includes(itemType);
}

export function deriveOutfitShoppingRequirement(input: {
  role: CompleteTheLookRole;
  anchor: EliseWardrobeCandidate | null;
  ownedComponents: EliseWardrobeCandidate[];
  constraints: OutfitCustomerConstraints;
}): OutfitShoppingRequirement {
  const reasonCodes: string[] = ['fills_missing_outfit_role'];
  const neighbours = [input.anchor, ...input.ownedComponents].filter((c): c is EliseWardrobeCandidate => Boolean(c));
  const families = new Set<string>();
  for (const c of neighbours) for (const f of c.colorFamilies) families.add(f);
  // A neutral is the evidence-safe complement to anything already chosen;
  // when the look is already neutral, a neutral still keeps it coherent.
  const preferredFamilies = families.size ? ['neutral'] : [];
  if (preferredFamilies.length) reasonCodes.push('neutral_complements_selected_pieces');
  // The anchor's own formality leads; otherwise the most common among the
  // chosen pieces (ties -> first seen, deterministic).
  const formalities = neighbours.map((c) => c.formality?.toLowerCase().slice(0, 30)).filter((f): f is string => Boolean(f));
  const counts = new Map<string, number>();
  for (const f of formalities) counts.set(f, (counts.get(f) ?? 0) + 1);
  const anchorFormality = input.anchor?.formality?.toLowerCase().slice(0, 30) ?? null;
  const formality = anchorFormality ??
    ([...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null);
  if (formality) reasonCodes.push('matches_outfit_formality');
  // Mandatory colour only from the customer's own words, and only one.
  const mandatoryColor = input.constraints.requestedColors[0] ?? null;
  if (mandatoryColor) reasonCodes.push('customer_requested_color');
  return {
    role: input.role,
    plannerItemType: PLANNER_ITEM_TYPE_BY_ROLE[input.role],
    mandatory: { color: mandatoryColor },
    preferences: { colorFamilies: preferredFamilies, formality },
    reasonCodes: reasonCodes.slice(0, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes),
  };
}

/**
 * Bounded hint for the existing planner call. Item type and the customer's
 * stated colour only -- never preferences, ids, titles or ownership.
 */
export function plannerOutfitContextFor(requirement: OutfitShoppingRequirement | null):
  | { missing_item_type: OutfitShoppingRequirement['plannerItemType']; customer_color?: string }
  | null {
  if (!requirement) return null;
  return {
    missing_item_type: requirement.plannerItemType,
    ...(requirement.mandatory.color ? { customer_color: requirement.mandatory.color } : {}),
  };
}

// ── Verified product ranking ──────────────────────────────────────────────────

const FORMALITY_WORDS: Array<[RegExp, string]> = [
  [/\b(?:tailored|wool|pleated|oxford|loafer|leather|silk|satin|blazer|trouser)s?\b/i, 'smart casual'],
  [/\b(?:sneaker|jogger|hoodie|denim|jean|cargo|sweatshirt|canvas)s?\b/i, 'casual'],
  [/\b(?:heel|pump|stiletto|sequin|velvet|tuxedo|gown)s?\b/i, 'formal'],
];

const COLOR_TOKENS = [
  'black', 'white', 'cream', 'ivory', 'beige', 'tan', 'camel', 'brown', 'grey', 'gray', 'charcoal',
  'navy', 'blue', 'green', 'olive', 'khaki', 'red', 'burgundy', 'pink', 'purple', 'yellow', 'orange',
];

/** Read ONLY garment facts from the title. Unknown stays unknown. */
export function productAsCandidate(product: ClientProduct): EliseWardrobeCandidate {
  const title = String(product.title ?? '').slice(0, 200);
  const lower = title.toLowerCase();
  const colors = COLOR_TOKENS.filter((c) => new RegExp(`\\b${c}\\b`).test(lower)).map((c) => (c === 'gray' ? 'grey' : c));
  const formality = FORMALITY_WORDS.find(([re]) => re.test(lower))?.[1] ?? null;
  const silhouette = /\b(?:oversized|wide[- ]leg|relaxed|baggy)\b/.test(lower)
    ? 'oversized'
    : /\b(?:slim|tailored|straight[- ]leg|fitted|skinny)\b/.test(lower)
    ? 'tailored'
    : null;
  return {
    candidateId: `card_${product.number}`,
    sourceType: 'commerce_product',
    actorRelationship: 'discovered',
    title,
    category: null,
    subcategory: null,
    colors,
    colorFamilies: inferColorFamilies(colors),
    materials: [],
    textures: [],
    patterns: [],
    silhouette,
    fit: null,
    proportionRole: silhouette === 'oversized' ? 'volume' : silhouette === 'tailored' ? 'streamlined' : null,
    layeringRole: inferLayeringRole(lower, null),
    formality,
    seasons: [],
    occasions: [],
    styleAttributes: [],
    brand: null,
    confidence: null,
    canonicalResourceIds: {},
  };
}

export interface RankedCommerceOutcome {
  status: OutfitCommerceStatus;
  alternatives: OutfitCommerceAlternative[];
  /** Listed price of the top eligible alternative, when verified in USD. */
  topListedPrice: number | null;
  topPriceStatus: 'known' | 'unknown_price' | 'mixed_currency' | 'none';
}

/**
 * Read a card's LISTED price. Only an explicit USD currency with a coherent
 * (absent or `$`) symbol is a known price; anything else is unknown or a
 * different currency, and is never converted or "corrected". Local on purpose:
 * the shared Corporate Intelligence modules may only be reached through the
 * governed CI-04 / OC-01 importer set (see its boundaries test).
 */
const USD_PRICE = /^\$?\s?([0-9][0-9,]{0,9}(?:\.[0-9]{1,2})?)$/;

export function priceOf(product: Pick<ClientProduct, 'listedPrice' | 'currency'>): {
  amount: number | null;
  status: 'known' | 'unknown_price' | 'mixed_currency';
} {
  if (!product.listedPrice) return { amount: null, status: 'unknown_price' };
  if (product.currency !== 'USD') {
    return { amount: null, status: product.currency ? 'mixed_currency' : 'unknown_price' };
  }
  const m = String(product.listedPrice).trim().match(USD_PRICE);
  if (!m) return { amount: null, status: 'unknown_price' };
  const amount = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(amount) && amount > 0 ? { amount, status: 'known' } : { amount: null, status: 'unknown_price' };
}

export function rankCommerceForOutfit(input: {
  results: ClientCommerceResults | null;
  plannedItemType: string | null;
  role: CompleteTheLookRole;
  outfitPieces: EliseWardrobeCandidate[];
  requirement: OutfitShoppingRequirement | null;
  budget: OutfitBudget | null;
}): RankedCommerceOutcome {
  const none = (status: OutfitCommerceStatus): RankedCommerceOutcome => ({
    status,
    alternatives: [],
    topListedPrice: null,
    topPriceStatus: 'none',
  });
  const results = input.results;
  if (!results) return none('not_requested');
  if (results.kind === 'compare' || results.kind === 'action') return none('not_applicable');
  if (results.status === 'empty') return none('empty');
  if (results.status !== 'ready' || !Array.isArray(results.products) || !results.products.length) {
    return none('unavailable');
  }
  if (!itemTypeFillsRole(input.plannedItemType, input.role)) return none('role_mismatch');

  type Row = { alt: OutfitCommerceAlternative; score: number; price: ReturnType<typeof priceOf> };
  const rows: Row[] = [];
  let excludedForBudget = 0;
  for (const product of results.products.slice(0, OUTFIT_INTELLIGENCE_LIMITS.maxCardNumber)) {
    if (!Number.isInteger(product.number) || product.number < 1 || product.number > OUTFIT_INTELLIGENCE_LIMITS.maxCardNumber) {
      continue;
    }
    const reasons: string[] = [];
    const price = priceOf(product);
    // Hard eligibility: a stated budget that a VERIFIED price exceeds.
    let withinBudget: OutfitCommerceAlternative['withinBudget'] = 'unknown';
    if (input.budget) {
      if (price.status === 'known' && price.amount !== null) {
        withinBudget = price.amount <= input.budget.amount ? 'yes' : 'no';
      }
      if (withinBudget === 'no') {
        excludedForBudget += 1;
        continue;
      }
      if (withinBudget === 'unknown') reasons.push('price_not_verified_for_budget');
    }
    const asCandidate = productAsCandidate(product);
    const productRole = asOutfitRole(asCandidate.layeringRole);
    let score = 0.5;
    if (productRole === input.role) {
      score += 0.15;
      reasons.push('fills_missing_role');
    } else if (productRole && productRole !== input.role) {
      score -= 0.2;
      reasons.push('role_unclear_from_listing');
    } else {
      reasons.push('role_from_search_only');
    }
    // Outfit compatibility against every chosen piece, via the existing scorer.
    const pairs = input.outfitPieces.map((piece) =>
      scoreWardrobeCompatibility({ focus: piece, candidate: asCandidate, intent: 'build_outfit' })
    );
    if (pairs.length && asCandidate.colors.length) {
      const colorMean = pairs.reduce((a, p) => a + p.dimensions.colorHarmony, 0) / pairs.length;
      score += (colorMean - 0.5) * 0.4;
      if (colorMean >= 0.75) reasons.push('color_coordinates_with_outfit');
    } else {
      reasons.push('color_not_listed');
    }
    if (pairs.length && asCandidate.proportionRole) {
      const silMean = pairs.reduce((a, p) => a + p.dimensions.silhouetteBalance, 0) / pairs.length;
      score += (silMean - 0.5) * 0.2;
      if (silMean >= 0.8) reasons.push('proportion_balances_outfit');
    }
    const mandatory = input.requirement?.mandatory.color ?? null;
    if (mandatory) {
      if (asCandidate.colors.includes(mandatory)) {
        score += 0.1;
        reasons.push('matches_requested_color');
      } else {
        score -= 0.1;
        reasons.push('requested_color_not_confirmed');
      }
    }
    const preferredFormality = input.requirement?.preferences.formality ?? null;
    if (preferredFormality && asCandidate.formality) {
      const same = asCandidate.formality.split(' ').some((w) => preferredFormality.includes(w));
      score += same ? 0.08 : -0.04;
      if (same) reasons.push('formality_consistent');
    }
    if (withinBudget === 'yes') reasons.push('within_stated_budget');
    const fit: OutfitFitBand = score >= 0.72 ? 'strong' : score >= 0.55 ? 'good' : 'tentative';
    rows.push({
      alt: {
        cardNumber: product.number,
        fit,
        withinBudget,
        reasonCodes: [...new Set(reasons)].slice(0, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes),
      },
      score,
      price,
    });
  }
  if (!rows.length) return none(excludedForBudget > 0 ? 'none_within_budget' : 'empty');
  rows.sort((a, b) => b.score - a.score || a.alt.cardNumber - b.alt.cardNumber);
  const top = rows.slice(0, OUTFIT_INTELLIGENCE_LIMITS.commerceAlternativesPerLook);
  return {
    status: 'ready',
    alternatives: top.map((r) => r.alt),
    topListedPrice: top[0].price.status === 'known' ? top[0].price.amount : null,
    topPriceStatus: top[0].price.status,
  };
}

/**
 * Additional purchase cost for one look. Owned pieces add nothing; a purchase
 * with an unverified price makes the whole figure unknown -- a missing price
 * is never treated as zero, and the figure is never a checkout total.
 */
export function outfitPurchaseCost(input: {
  purchaseSlots: number;
  topListedPrice: number | null;
  topPriceStatus: RankedCommerceOutcome['topPriceStatus'];
}): OutfitCost {
  if (input.purchaseSlots === 0) {
    return { status: 'no_purchase', amount: 0, currency: null, basis: 'listed_merchandise_prices' };
  }
  if (input.purchaseSlots === 1 && input.topPriceStatus === 'known' && input.topListedPrice !== null) {
    return { status: 'known', amount: input.topListedPrice, currency: 'USD', basis: 'listed_merchandise_prices' };
  }
  return {
    status: input.topPriceStatus === 'mixed_currency' ? 'mixed_currency' : 'unknown_price',
    amount: null,
    currency: null,
    basis: 'listed_merchandise_prices',
  };
}
