/**
 * Build 42 — Elise Advanced Outfit Intelligence V1: wardrobe investment
 * analysis (Intelligence F) and budget reading (Intelligence I).
 *
 * Extends the existing purchase-advice signals (eliseWardrobeGap.ts
 * `buildPurchaseAdvice`, which stays authoritative for `purchaseAdvice`) with
 * evidence-based utility:
 *
 *   - compatibleOutfitCount counts DISTINCT, structurally valid outfits built
 *     from the prospective piece plus REVIEWED owned pieces, evaluated by the
 *     same outfit evaluator the looks use. It is bounded by
 *     `investmentCombinationCap` and is never extrapolated to the whole Closet
 *     (`boundedToReviewedPieces: true` is a constant of the contract);
 *   - redundancy reuses the existing scorer's near-duplicate signals;
 *   - "gaps addressed" reuses the existing gap vocabulary;
 *   - the engine can, and does, recommend no purchase.
 *
 * Saved, shared, scanned and discovered items are NEVER counted as owned: only
 * `actorRelationship === 'owned'` enters the owned pool.
 */

import type {
  EliseFocusedItem,
  EliseScoredCandidate,
  EliseWardrobeGap,
} from './eliseAdviceTypes.ts';
import { scoreWardrobeCompatibility } from './eliseCompatibilityScoring.ts';
import { type CompleteTheLookRole, ROLE_CODE, requiredRolesFor } from './eliseCompleteTheLook.ts';
import {
  asOutfitRole,
  evaluateOutfit,
  type OutfitScoringContext,
} from './eliseOutfitComposition.ts';
import {
  type OutfitBudget,
  type OutfitBudgetStatus,
  OUTFIT_INTELLIGENCE_LIMITS,
  type WardrobeInvestment,
} from './eliseOutfitIntelligenceTypes.ts';

const INVESTMENT_REQUEST =
  /\b(?:worth\s+(?:it|buying|the\s+money)|should\s+i\s+(?:buy|get|purchase)|do\s+i\s+need|(?:own|have)\s+(?:anything|something)\s+similar|how\s+many\s+(?:outfits|looks)|versatile|good\s+investment|add\s+to\s+my\s+wardrobe)\b/i;

export function isWardrobeInvestmentRequest(message: string): boolean {
  return typeof message === 'string' && INVESTMENT_REQUEST.test(message.slice(0, 600));
}

function occasionFromFormality(value: string | null): string | null {
  if (!value) return null;
  const v = value.toLowerCase();
  if (/formal|evening|cocktail|dressy/.test(v)) return 'evening';
  if (/smart|business|office|work|tailored/.test(v)) return 'smart_casual';
  if (/casual|relaxed|street|weekend/.test(v)) return 'casual';
  return null;
}

/**
 * Evaluate a PROSPECTIVE (not owned) focused piece against reviewed owned
 * evidence. Returns null when the focus is already owned (nothing to buy).
 */
export function analyzeWardrobeInvestment(input: {
  focused: EliseFocusedItem;
  shortlist: EliseScoredCandidate[];
  wardrobeGap: EliseWardrobeGap | null;
  wardrobeUnavailable: boolean;
  ctx: OutfitScoringContext;
}): WardrobeInvestment | null {
  const anchor = input.focused.candidate;
  const bounded = {
    combinationCap: OUTFIT_INTELLIGENCE_LIMITS.investmentCombinationCap,
    boundedToReviewedPieces: true as const,
  };
  if (anchor && anchor.actorRelationship === 'owned') return null;
  const anchorRole = asOutfitRole(anchor?.layeringRole);
  if (!anchor || !anchorRole) {
    return {
      verdict: 'insufficient_evidence',
      compatibleOutfitCount: 0,
      combinationsEvaluated: 0,
      similarOwnedCount: 0,
      similarOwnedIds: [],
      gapsAddressed: [],
      occasionCoverage: [],
      recommendNoPurchase: false,
      evidenceStatus: 'insufficient',
      reasonCodes: ['no_resolved_item_to_evaluate'],
      ...bounded,
    };
  }
  if (input.wardrobeUnavailable) {
    return {
      verdict: 'insufficient_evidence',
      compatibleOutfitCount: 0,
      combinationsEvaluated: 0,
      similarOwnedCount: 0,
      similarOwnedIds: [],
      gapsAddressed: [],
      occasionCoverage: [],
      recommendNoPurchase: false,
      evidenceStatus: 'unavailable',
      reasonCodes: ['wardrobe_evidence_unavailable'],
      ...bounded,
    };
  }

  const owned = input.shortlist.filter(
    (s) => s.candidate.actorRelationship === 'owned' && asOutfitRole(s.candidate.layeringRole) !== null,
  );

  // Redundancy: same role AND the existing scorer flags a near duplicate.
  const similar = owned.filter((s) => {
    if (asOutfitRole(s.candidate.layeringRole) !== anchorRole) return false;
    const pair = scoreWardrobeCompatibility({ focus: anchor, candidate: s.candidate, intent: 'purchase_advice' });
    return pair.reasons.includes('near_duplicate_alternative') || pair.warnings.includes('possible_redundancy');
  });

  // Distinct validated outfits, bounded.
  const required = requiredRolesFor(anchorRole);
  const optionsByRole = required.map((role) =>
    owned
      .filter((s) => asOutfitRole(s.candidate.layeringRole) === role)
      .slice(0, OUTFIT_INTELLIGENCE_LIMITS.perRoleCandidates)
      .map((s) => s.candidate)
  );
  let evaluated = 0;
  const signatures = new Set<string>();
  const occasions = new Set<string>();
  const walk = (index: number, chosen: Array<{ role: CompleteTheLookRole; candidate: typeof anchor }>) => {
    if (evaluated >= OUTFIT_INTELLIGENCE_LIMITS.investmentCombinationCap) return;
    if (index === required.length) {
      evaluated += 1;
      const pieces = [{ role: anchorRole, candidate: anchor }, ...chosen];
      const result = evaluateOutfit({
        pieces,
        requiredCount: required.length,
        filledRequired: chosen.length,
        ctx: input.ctx,
      });
      // A combination counts only when it is complete, structurally valid and
      // not merely tentative: theoretical pairings are not usable outfits.
      if (result.valid && chosen.length === required.length && result.band !== 'tentative') {
        signatures.add(chosen.map((c) => c.candidate!.candidateId).sort().join('|'));
        for (const c of chosen) {
          const occ = occasionFromFormality(c.candidate!.formality);
          if (occ) occasions.add(occ);
        }
      }
      return;
    }
    for (const candidate of optionsByRole[index]) {
      walk(index + 1, [...chosen, { role: required[index], candidate }]);
      if (evaluated >= OUTFIT_INTELLIGENCE_LIMITS.investmentCombinationCap) return;
    }
  };
  if (optionsByRole.every((opts) => opts.length > 0)) walk(0, []);

  const anchorGapCode = ROLE_CODE[anchorRole].code;
  const gapsAddressed = (input.wardrobeGap?.gapCodes ?? []).filter((code) => code === anchorGapCode).slice(0, 4);
  const compatible = signatures.size;
  const reasonCodes: string[] = [];
  let verdict: WardrobeInvestment['verdict'];
  if (similar.length > 0) {
    verdict = 'skip_similar_owned';
    reasonCodes.push('similar_piece_already_owned', 'no_false_urgency');
  } else if (owned.length === 0) {
    verdict = 'insufficient_evidence';
    reasonCodes.push('no_reviewed_owned_pieces');
  } else if (compatible >= 3) {
    verdict = 'strong_addition';
    reasonCodes.push('pairs_with_multiple_owned_outfits');
  } else if (compatible >= 1) {
    verdict = 'consider';
    reasonCodes.push('pairs_with_some_owned_pieces');
  } else {
    verdict = 'limited_fit';
    reasonCodes.push('no_validated_outfit_with_reviewed_pieces');
  }
  if (gapsAddressed.length) reasonCodes.push('addresses_wardrobe_gap');
  if (!optionsByRole.every((opts) => opts.length > 0)) reasonCodes.push('complementary_roles_not_reviewed');
  reasonCodes.push('counts_bounded_to_reviewed_pieces');

  return {
    verdict,
    compatibleOutfitCount: compatible,
    combinationsEvaluated: evaluated,
    similarOwnedCount: similar.length,
    similarOwnedIds: similar.slice(0, 4).map((s) => s.candidate.candidateId.slice(0, OUTFIT_INTELLIGENCE_LIMITS.idLength)),
    gapsAddressed,
    occasionCoverage: [...occasions].sort().slice(0, 3),
    recommendNoPurchase: verdict === 'skip_similar_owned' || verdict === 'limited_fit',
    evidenceStatus: owned.length === 0 ? 'insufficient' : evaluated > 0 ? 'partial' : 'insufficient',
    reasonCodes: reasonCodes.slice(0, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes),
    ...bounded,
  };
}

// ── Budget (Intelligence I) ─────────────────────────────────────────────────

const BUDGET_USD =
  /\b(?:under|below|less\s+than|max(?:imum)?(?:\s+of)?|budget(?:\s+(?:is|of))?|up\s+to|within|no\s+more\s+than)\s*(?:of\s+)?(?:\$\s?|usd\s?)?([0-9][0-9,]{0,6}(?:\.[0-9]{1,2})?)\s*(?:dollars|usd|bucks)?/i;
const OTHER_CURRENCY = /(?:[€£¥]\s?[0-9]|\b[0-9][0-9,.]*\s?(?:eur|euros?|gbp|pounds?|jpy|yen|cad|aud)\b)/i;
const TOTAL_SCOPE = /\b(?:total|in\s+total|whole\s+(?:outfit|look)|entire\s+(?:outfit|look)|for\s+everything|all\s+in|altogether|overall)\b/i;

/**
 * Deterministic budget reading. Only US dollars are understood: no exchange
 * rate exists in this system, so any other currency is reported as
 * unsupported rather than converted.
 */
export function readOutfitBudget(message: string): { budget: OutfitBudget | null; status: OutfitBudgetStatus } {
  const text = typeof message === 'string' ? message.slice(0, 600) : '';
  if (OTHER_CURRENCY.test(text)) return { budget: null, status: 'unsupported_currency' };
  const m = text.match(BUDGET_USD);
  if (!m) return { budget: null, status: 'none' };
  // A bare number with no money context ("under 2 layers") is not a budget.
  const hasMoneyCue = /\$|usd|dollars|bucks|budget/i.test(m[0]);
  if (!hasMoneyCue) return { budget: null, status: 'none' };
  const amount = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) return { budget: null, status: 'none' };
  return {
    budget: { amount, currency: 'USD', scope: TOTAL_SCOPE.test(text) ? 'total' : 'per_item' },
    status: 'parsed',
  };
}
