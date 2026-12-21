/**
 * E-4 closet-aware advice pipeline orchestrator.
 */

import type { EliseVisualContextEnvelope } from './eliseVisualContextTypes.ts';
import type {
  EliseAdvicePipelineResult,
  EliseAdviceIntent,
  EliseClosetCensus,
  EliseWardrobeContextMode,
} from './eliseAdviceTypes.ts';
import {
  classifyEliseAdviceIntent,
  intentAllowsCommerce,
} from './eliseAdviceIntents.ts';
import { resolveEliseFocusedItem } from './eliseFocusResolution.ts';
import {
  retrieveAuthorizedWardrobeCandidates,
  type EliseWardrobeDataSource,
} from './eliseWardrobeRetrieval.ts';
import { rankAndBoundCandidates } from './eliseCompatibilityScoring.ts';
import {
  analyzeWardrobeGap,
  buildMultiLooks,
  buildPurchaseAdvice,
} from './eliseWardrobeGap.ts';
import {
  buildEliseAdviceMetadata,
  buildEliseAdvicePromptBlock,
  deriveWardrobeContextMode,
} from './eliseAdvicePrompt.ts';
import {
  buildCompleteTheLook,
  completeTheLookToAdviceLooks,
  isCompleteTheLookRequest,
  isCommerceProductAnchored,
  isStyleWithMyWardrobeRequest,
} from './eliseCompleteTheLook.ts';
import {
  buildOutfitIntelligence,
  buildOutfitIntelligencePromptBlock,
  type OutfitIntelligenceBuild,
} from './eliseOutfitIntelligence.ts';
import { escapePromptData } from './promptHardening.ts';

export interface EliseAdviceFlagState {
  adviceIntentsV1: boolean;
  closetRetrievalV1: boolean;
  compatibilityScoringV1: boolean;
  wardrobeGapV1: boolean;
  purchaseAdviceV1: boolean;
  multiLookV1: boolean;
  /**
   * Build 34 / K+ Wardrobe Concierge V1. Off -> every Concierge behaviour in
   * this pipeline is bypassed and the result is the pre-Concierge one.
   */
  conciergeV1?: boolean;
  /**
   * Build 42 Complete the Look v1. Requires multiLookV1 as well; either off ->
   * the pre-existing multi-look behaviour, byte-identical.
   */
  completeTheLookV1?: boolean;
  /**
   * VTO 2.1 "Style with my wardrobe". Lets the fixed product-styling request
   * reach the Complete the Look path. Needs completeTheLookV1 + multiLookV1 and
   * an anchoring envelope too; off -> classification byte-identical.
   */
  styleWithWardrobeV1?: boolean;
  /**
   * Build 42 Advanced Outfit & Commerce Intelligence V1. Requires retrieval,
   * scoring and multiLookV1 as well; any of them off -> not run, and the
   * result object has exactly its pre-existing keys.
   */
  advancedOutfitV1?: boolean;
}

function extractOccasionTokens(message: string): string[] {
  const tokens: string[] = [];
  const patterns: Array<[RegExp, string]> = [
    [/\bwork\b/i, 'work'],
    [/\bdinner\b/i, 'dinner'],
    [/\bwedding\b/i, 'wedding'],
    [/\bdate\b/i, 'date'],
    [/\bcocktail\b/i, 'cocktail'],
    [/\bformal\b/i, 'formal'],
    [/\bcausal\b|\bcasual\b/i, 'casual'],
    [/\boffice\b/i, 'office'],
  ];
  for (const [re, token] of patterns) {
    if (re.test(message)) tokens.push(token);
  }
  return tokens;
}

function extractSeasonTokens(message: string, weatherSummary?: string | null): string[] {
  const blob = `${message} ${weatherSummary ?? ''}`;
  const tokens: string[] = [];
  for (const season of ['summer', 'winter', 'spring', 'fall', 'autumn']) {
    if (new RegExp(`\\b${season}\\b`, 'i').test(blob)) {
      tokens.push(season === 'autumn' ? 'fall' : season);
    }
  }
  return tokens;
}

function extractSignatureTokens(summary?: string | null): string[] {
  if (!summary) return [];
  return summary
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2)
    .slice(0, 12);
}

export async function runEliseAdvicePipeline(input: {
  message: string;
  actorId: string;
  envelope: EliseVisualContextEnvelope | null;
  data: EliseWardrobeDataSource;
  flags: EliseAdviceFlagState;
  weatherSummary?: string | null;
  signatureStyleSummary?: string | null;
  /**
   * C2 sections 26/27. Deterministic Closet census, when the caller could
   * compute one. Null is a normal state (no K+, flag off, query failed) and
   * degrades gap claims to bounded scope rather than failing the turn.
   */
  census?: EliseClosetCensus | null;
}): Promise<(EliseAdvicePipelineResult & { outfitIntelligence?: OutfitIntelligenceBuild | null }) | null> {
  const flags = input.flags;
  if (!flags.adviceIntentsV1) return null;
  const conciergeV1 = Boolean(flags.conciergeV1);

  const noShopping = /\b(without\s+buying|no\s+shopping|closet\s+only)\b/i.test(input.message);
  // Build 42 Complete the Look v1. "Complete the look" does not match the
  // existing wardrobe_gap phrase ("complete look" / "complete this look") and
  // fell through to general_style_advice, which builds no looks. With the flag
  // on, an explicit request is served by the existing build_outfit intent --
  // owned-first retrieval, gap analysis, no unrequested commerce. Flag off ->
  // classification is unchanged.
  //
  // Only when the turn carries visual evidence that can anchor the look (the
  // envelope exists only with ELISE_CONTEXT_NORMALIZATION_V1). Without one there
  // is nothing to build around, and rerouting would swap the pre-existing
  // answer for anchor-less generic looks -- so the turn stays byte-identical.
  const completeTheLookRequested = Boolean(
    flags.completeTheLookV1 &&
      flags.multiLookV1 &&
      (input.envelope?.evidence?.length ?? 0) > 0 &&
      (isCompleteTheLookRequest(input.message) ||
        // VTO 2.1: a natural "style this with what I own" request, ONLY when
        // the focused evidence is the prospective commerce product.
        (flags.styleWithWardrobeV1 === true &&
          isCommerceProductAnchored(input.envelope) &&
          isStyleWithMyWardrobeRequest(input.message))),
  );
  const intent: EliseAdviceIntent = completeTheLookRequested
    ? 'build_outfit'
    : classifyEliseAdviceIntent(input.message, {
      preferClosetFirst: true,
      noShopping,
    });

  let shortlist = [] as ReturnType<typeof rankAndBoundCandidates>;
  let retrievalLatencyMs = 0;
  let scoringLatencyMs = 0;
  let authorizedCount = 0;
  let rejectedCount = 0;
  let countsBySource: Record<string, number> = {};
  let ownershipSourceCounts: Record<string, number> = {};
  let partialFailure = false;
  let inventoryCount = 0;

  // C2 section 20. Retrieval runs BEFORE focus resolution because a possessive
  // phrase ("my brown loafers") can only be matched against candidates the
  // actor is already authorized for. Retrieval never consults the focus, so
  // reordering these two is behaviour-preserving; scoring, which does consult
  // it, still runs after both.
  let authorizedCandidates: Awaited<
    ReturnType<typeof retrieveAuthorizedWardrobeCandidates>
  >['candidates'] = [];

  if (flags.closetRetrievalV1) {
    const retrieval = await retrieveAuthorizedWardrobeCandidates({
      actorId: input.actorId,
      intent,
      message: input.message,
      data: input.data,
    });
    retrievalLatencyMs = retrieval.retrievalLatencyMs;
    authorizedCount = retrieval.authorizedCount;
    rejectedCount = retrieval.rejectedCount;
    countsBySource = retrieval.countsBySource;
    ownershipSourceCounts = retrieval.ownershipSourceCounts;
    partialFailure = retrieval.partialFailure;
    inventoryCount = retrieval.candidates.length;
    authorizedCandidates = retrieval.candidates;
  }

  const focused = resolveEliseFocusedItem({
    envelope: input.envelope,
    message: input.message,
    authorizedCandidates,
    conciergeV1,
  });

  if (flags.closetRetrievalV1) {
    const retrieval = { candidates: authorizedCandidates };
    if (flags.compatibilityScoringV1) {
      const scoreStarted = Date.now();
      shortlist = rankAndBoundCandidates({
        focus: focused,
        candidates: retrieval.candidates,
        intent,
        occasionTokens: extractOccasionTokens(input.message),
        seasonTokens: extractSeasonTokens(input.message, input.weatherSummary),
        signatureStyleTokens: extractSignatureTokens(input.signatureStyleSummary),
      });
      scoringLatencyMs = Date.now() - scoreStarted;
    } else {
      // Retrieval without scoring: owned-first bounded shortlist.
      shortlist = retrieval.candidates.slice(0, 10).map((candidate, index) => ({
        candidate,
        score: {
          total: Math.max(0.1, 1 - index * 0.05),
          dimensions: {
            categoryRole: 0.5,
            colorHarmony: 0.5,
            silhouetteBalance: 0.5,
            materialTexture: 0.5,
            formality: 0.5,
            season: 0.5,
            occasion: 0.5,
            signatureStyle: 0.5,
            ownershipPriority: candidate.actorRelationship === 'owned' ? 1 : 0.5,
            redundancyPenalty: 0.7,
          },
          reasons: ['retrieval_order_only'],
          warnings: [],
        },
        recommendationRole: index === 0 ? 'primary' : 'alternative',
      }));
    }
  }

  // Enforce commerce deferral when shopping not requested.
  if (!intentAllowsCommerce(intent, input.message)) {
    shortlist = shortlist.filter((s) => s.candidate.actorRelationship !== 'discovered');
  }

  const wardrobeGap =
    flags.wardrobeGapV1 &&
    (intent === 'wardrobe_gap' || intent === 'build_outfit' || intent === 'multi_look_generation')
      ? analyzeWardrobeGap({
          focus: focused,
          shortlist,
          inventoryCount,
          partialFailure,
          census: input.census ?? null,
          conciergeV1,
        })
      : null;

  const purchaseAdvice =
    flags.purchaseAdviceV1 && (intent === 'purchase_advice' || intent === 'wardrobe_gap')
      ? buildPurchaseAdvice({ intent, focus: focused, shortlist, wardrobeGap })
      : null;

  // Build 42 Complete the Look v1. Any look-building turn that has a resolved
  // anchor gets anchored, occasion-directed looks (an explicit request was
  // routed to build_outfit above). When it produces a result, the existing
  // `looks` payload is DERIVED from it, so released clients render the
  // structurally valid looks without an update. No anchor -> null -> the
  // pre-existing multi-look builder runs unchanged.
  const completeTheLook =
    flags.completeTheLookV1 &&
    flags.multiLookV1 &&
    (intent === 'multi_look_generation' || intent === 'build_outfit')
      ? buildCompleteTheLook({ focused, shortlist, census: input.census ?? null })
      : null;

  const looks = completeTheLook
    ? completeTheLookToAdviceLooks(completeTheLook)
    : flags.multiLookV1 && (intent === 'multi_look_generation' || intent === 'build_outfit')
      ? buildMultiLooks({ intent, shortlist, wardrobeGap, conciergeV1 })
      : null;

  // Build 42 Advanced Outfit Intelligence V1 (default OFF). Runs on the SAME
  // authorized, scored shortlist; adds no model, provider or storage call.
  const advancedOutfitOn = Boolean(
    flags.advancedOutfitV1 && flags.closetRetrievalV1 && flags.compatibilityScoringV1 && flags.multiLookV1,
  );
  const outfitIntelligence = advancedOutfitOn
    ? buildOutfitIntelligence({
      intent,
      message: input.message,
      focused,
      shortlist,
      wardrobeGap,
      census: input.census ?? null,
      partialFailure,
      inventoryCount,
      closetRetrievalRan: flags.closetRetrievalV1,
      occasionTokens: extractOccasionTokens(input.message),
      seasonTokens: extractSeasonTokens(input.message, input.weatherSummary),
      signatureStyleTokens: extractSignatureTokens(input.signatureStyleSummary),
    })
    : null;

  const basePromptBlock = buildEliseAdvicePromptBlock({
    intent,
    focused,
    shortlist,
    wardrobeGap,
    purchaseAdvice,
    looks,
    conciergeV1,
    completeTheLook,
  });
  const promptBlock = outfitIntelligence
    ? `${basePromptBlock}\n\n${buildOutfitIntelligencePromptBlock(outfitIntelligence.result, escapePromptData)}`
    : basePromptBlock;

  const adviceMetadata = buildEliseAdviceMetadata({
    intent,
    focused,
    shortlist,
    wardrobeGap,
    purchaseAdvice,
    looks,
    conciergeV1,
    completeTheLook,
  });

  const wardrobeContextMode: EliseWardrobeContextMode = conciergeV1
    ? deriveWardrobeContextMode(shortlist, focused)
    : 'none';

  return {
    intent,
    focused,
    shortlist,
    wardrobeGap,
    purchaseAdvice,
    looks,
    completeTheLook,
    wardrobeContextMode,
    census: conciergeV1 ? (input.census ?? null) : null,
    promptBlock,
    adviceMetadata,
    telemetry: {
      adviceIntent: intent,
      candidateCountsBySource: countsBySource,
      authorizedCount,
      rejectedCount,
      retrievalLatencyMs,
      scoringLatencyMs,
      groundedCandidateCount: shortlist.length,
      ownershipSourceCounts,
      purchaseVerdict: purchaseAdvice?.verdict ?? null,
      wardrobeGapCategoryCode: wardrobeGap?.gapCodes[0] ?? null,
      multiLookCount: looks?.length ?? 0,
      flagState: {
        adviceIntentsV1: flags.adviceIntentsV1,
        closetRetrievalV1: flags.closetRetrievalV1,
        compatibilityScoringV1: flags.compatibilityScoringV1,
        wardrobeGapV1: flags.wardrobeGapV1,
        purchaseAdviceV1: flags.purchaseAdviceV1,
        multiLookV1: flags.multiLookV1,
        conciergeV1,
        // Reported only when set, so flag-off telemetry keeps its shape.
        ...(flags.completeTheLookV1 ? { completeTheLookV1: true } : {}),
        ...(advancedOutfitOn ? { advancedOutfitV1: true } : {}),
      },
      stableErrorClass: partialFailure ? 'retrieval_partial_failure' : null,
      // Section 54: aggregate dimensions only. Every value below is an enum, a
      // boolean or a count -- none of them can carry item text.
      wardrobeContextMode,
      focusResolutionClass: focused.resolution,
      focusAmbiguous: focused.resolution === 'closet_text_ambiguous',
      censusExhaustive: input.census?.exhaustive ?? false,
      censusTotalItems: input.census?.totalItems ?? 0,
      ...(flags.completeTheLookV1
        ? {
          completeTheLookMode: completeTheLook?.mode ?? 'none',
          completeTheLookOwnedRefCount: completeTheLook
            ? completeTheLook.looks.reduce((n, look) => n + look.ownedItems.length, 0)
            : 0,
          completeTheLookMissingRoleCount: completeTheLook
            ? completeTheLook.looks.reduce((n, look) => n + look.missingRoles.length, 0)
            : 0,
        }
        : {}),
    },
    // Present only when the capability ran, so flag-off results keep their keys.
    ...(advancedOutfitOn ? { outfitIntelligence } : {}),
  };
}
