/**
 * Build 42 — Elise Complete the Look v1 (deterministic core).
 *
 * Turns ONE anchor garment (normally the item the customer just scanned) into
 * up to three occasion-directed outfits -- casual, smart casual, evening --
 * built from pieces the customer ACTUALLY OWNS, with the roles that are still
 * needed reported as missing rather than filled with something invented.
 *
 * This is an extension of the existing multi-look authority, not a parallel
 * recommender. It consumes the same server-authorized, actor-scoped shortlist
 * that `rankAndBoundCandidates` produced, and when it runs, the pipeline
 * derives the existing `looks` payload from it, so released clients keep
 * rendering the shape they already understand.
 *
 * Invariants (enforced here, asserted by eliseCompleteTheLook.test.ts):
 *   - an owned reference is ALWAYS a shortlist candidate whose
 *     actorRelationship is 'owned'; nothing else may be presented as owned;
 *   - the anchor's own layering role is never filled a second time (no second
 *     jacket around a scanned jacket), and role conflicts are respected;
 *   - every look covers the anchor's required complementary roles, either with
 *     an owned item or as an explicit missing role -- never silently;
 *   - a missing role is a statement about the pieces reviewed, and is marked
 *     census-proven only when the exhaustive Closet census proves it absent;
 *   - no product, merchant, price, stock or URL is produced here. Shopping for
 *     a missing piece stays with the existing read-only commerce tool, on the
 *     customer's request;
 *   - no model call, no network, no clock, no randomness: same input, same
 *     output.
 */

import type {
  EliseClosetCensus,
  EliseFocusedItem,
  EliseScoredCandidate,
  EliseAdviceLook,
} from './eliseAdviceTypes.ts';
import { censusConfirmsRoleAbsent } from './eliseClosetCensus.ts';
import type { EliseVisualContextEnvelope } from './eliseVisualContextTypes.ts';

export const ELISE_COMPLETE_THE_LOOK_CONTRACT_VERSION = 'elise_complete_the_look_v1';

export const COMPLETE_THE_LOOK_OCCASIONS = ['casual', 'smart_casual', 'evening'] as const;
export type EliseCompleteTheLookOccasion = (typeof COMPLETE_THE_LOOK_OCCASIONS)[number];

/** Layering roles this module can compose around. Anything else -> no result. */
export type CompleteTheLookRole = 'base' | 'mid' | 'outer' | 'bottom' | 'shoe' | 'one_piece' | 'accessory';

export const COMPLETE_THE_LOOK_LIMITS = {
  looks: 3,
  /** Owned pieces per look, anchor excluded. Required roles (<=3) + 1 optional. */
  ownedItemsPerLook: 4,
} as const;

export interface EliseCompleteTheLookOwnedItem {
  candidateId: string;
  role: CompleteTheLookRole;
}

export interface EliseCompleteTheLookLook {
  lookId: string;
  occasion: EliseCompleteTheLookOccasion;
  /** Pieces the customer owns, in wearing order. Ids only -- never prose. */
  ownedItems: EliseCompleteTheLookOwnedItem[];
  /** Required roles no reviewed owned piece could fill for this occasion. */
  missingRoles: CompleteTheLookRole[];
  /** Existing gap-code vocabulary (missing_base, missing_shoe, ...). */
  missingPieceCodes: string[];
  /** Shopper-facing category hints for the missing roles (tops, shoes, ...). */
  missingCategoryHints: string[];
  /**
   * True only when EVERY missing role is proven absent from the whole Closet by
   * the exhaustive census. False means "not among the pieces reviewed", and the
   * prose must not say the customer does not own it.
   */
  missingEvidenceIsExhaustive: boolean;
}

export interface EliseCompleteTheLook {
  contractVersion: typeof ELISE_COMPLETE_THE_LOOK_CONTRACT_VERSION;
  /**
   * wardrobe -- at least one look uses an owned piece.
   * generic  -- no owned piece could be used; looks are labelled general ideas.
   */
  mode: 'wardrobe' | 'generic';
  anchor: {
    evidenceId: string | null;
    actorRelationship: string;
    role: CompleteTheLookRole;
    /** True only for an owned anchor. A scanned item is NOT owned. */
    owned: boolean;
  };
  looks: EliseCompleteTheLookLook[];
}

export const KNOWN_ROLES = new Set<CompleteTheLookRole>([
  'base', 'mid', 'outer', 'bottom', 'shoe', 'one_piece', 'accessory',
]);

export const ROLE_CODE: Record<CompleteTheLookRole, { code: string; categoryHint: string }> = {
  base: { code: 'missing_base', categoryHint: 'tops' },
  mid: { code: 'missing_layer', categoryHint: 'knitwear' },
  outer: { code: 'missing_layer', categoryHint: 'outerwear' },
  bottom: { code: 'missing_bottom', categoryHint: 'bottoms' },
  shoe: { code: 'missing_shoe', categoryHint: 'shoes' },
  one_piece: { code: 'missing_base', categoryHint: 'dresses' },
  accessory: { code: 'missing_accessory', categoryHint: 'accessories' },
};

/** Wearing order, used for stable output ordering inside a look. */
export const ROLE_ORDER: CompleteTheLookRole[] = ['base', 'one_piece', 'mid', 'outer', 'bottom', 'shoe', 'accessory'];

/**
 * Roles a conventional outfit needs AROUND the anchor. The anchor's own role is
 * never listed: it is already filled by the anchor.
 */
export function requiredRolesFor(anchorRole: CompleteTheLookRole): CompleteTheLookRole[] {
  switch (anchorRole) {
    case 'outer':
    case 'accessory':
      return ['base', 'bottom', 'shoe'];
    case 'mid':
      // A sweater is wearable on its own; a shirt underneath is optional.
      return ['bottom', 'shoe'];
    case 'base':
      return ['bottom', 'shoe'];
    case 'bottom':
      return ['base', 'shoe'];
    case 'one_piece':
      return ['shoe'];
    case 'shoe':
      return ['base', 'bottom'];
  }
}

/** Optional roles: filled only by an owned piece with a positive occasion signal. */
function optionalRolesFor(
  anchorRole: CompleteTheLookRole,
  occasion: EliseCompleteTheLookOccasion,
): CompleteTheLookRole[] {
  if (occasion === 'casual') return [];
  if (anchorRole === 'outer' || anchorRole === 'one_piece') {
    return occasion === 'evening' ? ['accessory'] : [];
  }
  if (anchorRole === 'accessory') return ['outer'];
  return ['outer'];
}

/** Roles that cannot be worn together. */
export const ROLE_CONFLICTS: Partial<Record<CompleteTheLookRole, CompleteTheLookRole[]>> = {
  one_piece: ['base', 'bottom'],
  base: ['one_piece'],
  bottom: ['one_piece'],
};

// ── Occasion signals ─────────────────────────────────────────────────────────
//
// Closet formality/occasion fields are free-form, so occasion fit is a bounded
// keyword reading of the candidate's own descriptive fields. It ranks; it never
// creates. A piece with an opposing signal and no supporting one is left out of
// that occasion rather than forced in (sneakers are not an evening shoe).

const OCCASION_SIGNALS: Record<EliseCompleteTheLookOccasion, string[]> = {
  casual: [
    'casual', 'relaxed', 'everyday', 'weekend', 'street', 'streetwear', 'sporty', 'athleisure',
    'denim', 'jean', 'jeans', 'sneaker', 'sneakers', 'trainer', 'trainers', 'tee', 't-shirt',
    'tshirt', 'hoodie', 'sweatshirt', 'shorts', 'canvas', 'jogger', 'joggers', 'cargo', 'graphic',
  ],
  smart_casual: [
    'smart casual', 'smart_casual', 'business casual', 'office', 'work', 'polished', 'tailored',
    'chino', 'chinos', 'loafer', 'loafers', 'button-down', 'button down', 'oxford shirt', 'blazer',
    'knit', 'cardigan', 'trouser', 'trousers', 'derby', 'polo', 'shirt', 'chelsea', 'ankle boot',
    'ankle boots', 'blouse', 'midi',
  ],
  evening: [
    'evening', 'dressy', 'formal', 'cocktail', 'party', 'night', 'date', 'gala', 'heel', 'heels',
    'pump', 'pumps', 'stiletto', 'satin', 'silk', 'sequin', 'sequined', 'velvet', 'dress shoe',
    'dress shoes', 'oxford', 'oxfords', 'tuxedo', 'slip dress', 'clutch', 'suit', 'patent',
  ],
};

const OCCASION_OPPOSING: Record<EliseCompleteTheLookOccasion, string[]> = {
  casual: ['tuxedo', 'gown', 'stiletto', 'gala', 'black tie'],
  smart_casual: ['hoodie', 'jogger', 'joggers', 'sweatpants', 'athletic', 'flip flop', 'flip flops', 'slides', 'gym'],
  evening: [
    'sneaker', 'sneakers', 'trainer', 'trainers', 'hoodie', 'sweatshirt', 'jogger', 'joggers',
    'shorts', 'athletic', 'sporty', 'flip flop', 'flip flops', 'slides', 'gym', 'sweatpants', 'cargo',
  ],
};

function candidateText(scored: EliseScoredCandidate): string {
  const c = scored.candidate;
  return [
    c.formality, c.subcategory, c.category, c.title, c.silhouette,
    ...c.occasions, ...c.styleAttributes, ...c.materials, ...c.textures,
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' | ')
    .toLowerCase()
    .slice(0, 600);
}

function containsTerm(text: string, term: string): boolean {
  // Word-boundary match; terms are fixed literals from the tables above.
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z])${escaped}($|[^a-z])`).test(text);
}

/**
 * A weak colour cue: darker pieces read as more evening-appropriate. It only
 * nudges ranking -- it never makes an opposed piece (black sneakers) eligible.
 */
const EVENING_COLORS = new Set(['black', 'navy', 'charcoal', 'burgundy', 'midnight', 'oxblood']);

interface OccasionFit {
  support: number;
  colorCue: number;
  opposed: boolean;
}

function occasionFit(scored: EliseScoredCandidate, occasion: EliseCompleteTheLookOccasion): OccasionFit {
  const text = candidateText(scored);
  const support = OCCASION_SIGNALS[occasion].filter((term) => containsTerm(text, term)).length;
  const opposed = OCCASION_OPPOSING[occasion].some((term) => containsTerm(text, term));
  const colorCue =
    occasion === 'evening' &&
    scored.candidate.colors.some((color) => EVENING_COLORS.has(String(color).toLowerCase()))
      ? 1
      : 0;
  return { support, colorCue, opposed };
}

function asRole(value: string | null | undefined): CompleteTheLookRole | null {
  return value && KNOWN_ROLES.has(value as CompleteTheLookRole) ? (value as CompleteTheLookRole) : null;
}

/** Ranking score for one owned candidate in one occasion. Higher is better. */
function pickScore(scored: EliseScoredCandidate, fit: OccasionFit, reused: boolean): number {
  const compatibility = Number.isFinite(scored.score.total) ? scored.score.total : 0;
  const affinity = Math.min(1, (fit.support + fit.colorCue) / 2);
  return compatibility * 0.6 + affinity * 0.4 - (fit.opposed ? 0.35 : 0) - (reused ? 0.12 : 0);
}

function eligibleForOccasion(fit: OccasionFit): boolean {
  // An opposing signal with no supporting one excludes the piece for this
  // occasion: it is reported as a missing role instead of being mis-styled.
  return !(fit.opposed && fit.support === 0);
}

function bestForRole(input: {
  role: CompleteTheLookRole;
  owned: EliseScoredCandidate[];
  occasion: EliseCompleteTheLookOccasion;
  taken: Set<string>;
  usedEarlier: Set<string>;
  requirePositiveSignal: boolean;
}): EliseScoredCandidate | null {
  let best: { scored: EliseScoredCandidate; score: number } | null = null;
  for (const scored of input.owned) {
    const id = scored.candidate.candidateId;
    if (input.taken.has(id)) continue;
    if (asRole(scored.candidate.layeringRole) !== input.role) continue;
    const fit = occasionFit(scored, input.occasion);
    if (!eligibleForOccasion(fit)) continue;
    if (input.requirePositiveSignal && fit.support === 0) continue;
    const score = pickScore(scored, fit, input.usedEarlier.has(id));
    if (
      !best ||
      score > best.score ||
      (score === best.score && id < best.scored.candidate.candidateId)
    ) {
      best = { scored, score };
    }
  }
  return best?.scored ?? null;
}

function conflictsWith(role: CompleteTheLookRole, filled: Set<CompleteTheLookRole>): boolean {
  if (filled.has(role)) return true;
  return (ROLE_CONFLICTS[role] ?? []).some((other) => filled.has(other));
}

function buildLook(input: {
  index: number;
  occasion: EliseCompleteTheLookOccasion;
  anchorRole: CompleteTheLookRole;
  owned: EliseScoredCandidate[];
  usedEarlier: Set<string>;
  census: EliseClosetCensus | null;
}): EliseCompleteTheLookLook {
  const filledRoles = new Set<CompleteTheLookRole>([input.anchorRole]);
  const taken = new Set<string>();
  const picked: EliseCompleteTheLookOwnedItem[] = [];
  const missing: CompleteTheLookRole[] = [];

  const required = requiredRolesFor(input.anchorRole);
  for (const role of required) {
    if (conflictsWith(role, filledRoles)) continue;
    const choice = bestForRole({
      role,
      owned: input.owned,
      occasion: input.occasion,
      taken,
      usedEarlier: input.usedEarlier,
      requirePositiveSignal: false,
    });
    if (choice) {
      picked.push({ candidateId: choice.candidate.candidateId, role });
      taken.add(choice.candidate.candidateId);
      filledRoles.add(role);
    } else {
      missing.push(role);
    }
  }

  // A one-piece can stand in for BOTH a missing top and a missing bottom, but
  // only when the anchor does not already occupy either of those roles and
  // neither of them was filled. It never displaces an owned piece.
  if (
    missing.includes('base') &&
    missing.includes('bottom') &&
    !filledRoles.has('base') &&
    !filledRoles.has('bottom')
  ) {
    const dress = bestForRole({
      role: 'one_piece',
      owned: input.owned,
      occasion: input.occasion,
      taken,
      usedEarlier: input.usedEarlier,
      requirePositiveSignal: false,
    });
    if (dress) {
      picked.push({ candidateId: dress.candidate.candidateId, role: 'one_piece' });
      taken.add(dress.candidate.candidateId);
      filledRoles.add('one_piece');
      missing.splice(0, missing.length, ...missing.filter((r) => r !== 'base' && r !== 'bottom'));
    }
  }

  for (const role of optionalRolesFor(input.anchorRole, input.occasion)) {
    if (picked.length >= COMPLETE_THE_LOOK_LIMITS.ownedItemsPerLook) break;
    if (conflictsWith(role, filledRoles)) continue;
    const choice = bestForRole({
      role,
      owned: input.owned,
      occasion: input.occasion,
      taken,
      usedEarlier: input.usedEarlier,
      requirePositiveSignal: true,
    });
    if (choice) {
      picked.push({ candidateId: choice.candidate.candidateId, role });
      taken.add(choice.candidate.candidateId);
      filledRoles.add(role);
    }
  }

  picked.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
  const orderedMissing = [...missing].sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b));

  return {
    lookId: `look_${input.index + 1}`,
    occasion: input.occasion,
    ownedItems: picked.slice(0, COMPLETE_THE_LOOK_LIMITS.ownedItemsPerLook),
    missingRoles: orderedMissing,
    missingPieceCodes: [...new Set(orderedMissing.map((r) => ROLE_CODE[r].code))],
    missingCategoryHints: [...new Set(orderedMissing.map((r) => ROLE_CODE[r].categoryHint))],
    missingEvidenceIsExhaustive:
      orderedMissing.length > 0 &&
      orderedMissing.every((role) => censusConfirmsRoleAbsent(input.census, role)),
  };
}

const COMPLETE_THE_LOOK_REQUEST =
  /\b(complete|finish)\s+(?:(?:the|this|my)\s+)?(look|outfit)\b/i;

/** True when the customer explicitly asked to complete a look. */
export function isCompleteTheLookRequest(message: string): boolean {
  return typeof message === 'string' && COMPLETE_THE_LOOK_REQUEST.test(message);
}

/**
 * VTO 2.1 "Style with my wardrobe". The fixed, editable request a commerce
 * product pre-fills into Elise's composer. It mentions "already own", which the
 * pre-existing classifier reads as find_owned_alternative (no looks), so the
 * request is recognised here and served by the same Complete the Look path.
 *
 * Gated separately (ELISE_STYLE_WITH_WARDROBE_V1_ENABLED, default OFF): Complete
 * the Look itself is already on in some environments, and widening its matcher
 * under that flag would change their behaviour on deploy.
 */
export const STYLE_WITH_MY_WARDROBE_PROMPT = 'Show me how I could style this with clothing I already own.';

// Deterministic, sentence-scoped signals -- no model call. A sentence asks to
// style the anchored product with the customer's own clothing when it refers to
// the product ("this"/"it") AND either
//   (a) asks to style/wear/pair it AND refers to clothing the customer owns, or
//   (b) asks for outfits/looks composed around it.
// Requests that belong to another intent are excluded on the WHOLE message:
// finding an owned look-alike, swapping a piece (Intelligent Replacement),
// shopping/discovery and Closet housekeeping keep their pre-existing routes.
const WARDROBE_DEICTIC = /\b(?:this|it|these)\b/i;
const WARDROBE_STYLE_VERB =
  /\b(?:style|styling|wear|wearing|pair|pairing|match|matches|goes?\s+with|going\s+with|go\s+well\s+with|works?\s+with|team\s+(?:it|this)\s+with|combine)\b/i;
const WARDROBE_OWNED_REFERENCE = new RegExp(
  [
    '\\bmy\\s+(?:own\\s+)?(?:digital\\s+)?(?:closet|wardrobe|clothes|clothing|pieces|items|things|stuff|outfits)\\b',
    '\\b(?:clothes|clothing|pieces|items|things|stuff|what)\\s+(?:that\\s+)?i\\s+(?:already\\s+)?(?:own|have)\\b',
    '\\b(?:do|did)\\s+i\\s+(?:already\\s+)?(?:own|have)\\b',
    '\\bi\\s+already\\s+(?:own|have)\\b',
  ].join('|'),
  'i',
);
const WARDROBE_COMPOSE_AROUND =
  /\b(?:outfits?|looks?)\b[^.?!;]{0,30}?\b(?:around|with|for|using|featuring|including)\s+(?:this|it|these)\b/i;
const WARDROBE_COMPOSE_VERB = /\b(?:put\s+together|build|create|make|give\s+me|show\s+me|suggest|style|plan)\b/i;
const WARDROBE_EXCLUDED = new RegExp(
  [
    // Owned alternative / look-alike (find_owned_alternative).
    '\\b(?:similar|alternatives?|instead\\s+of|same\\s+as|dupes?|look-?alikes?|equivalent|substitute)\\b',
    // Intelligent Replacement of a piece in a look.
    '\\b(?:replace|replacement|swap|switch\\s+out|change\\s+the|different)\\b',
    // Product discovery / purchase.
    '\\b(?:buy|purchase|shop|order|price|prices|cost|cheaper|on\\s+sale|in\\s+stock|where\\s+(?:can|do|could)\\s+i\\s+(?:get|find)|find\\s+me)\\b',
    // Closet housekeeping.
    '\\b(?:delete|remove|how\\s+many|organi[sz]e|sort)\\b',
    // Explicit refusal of the wardrobe.
    '\\bwithout\\s+(?:using\\s+)?my\\s+(?:closet|wardrobe|clothes)\\b',
    '\\bnot\\s+(?:from|with|using)\\s+my\\s+(?:closet|wardrobe|clothes)\\b',
  ].join('|'),
  'i',
);

function sentenceAsksStyleWithWardrobe(sentence: string): boolean {
  if (!WARDROBE_DEICTIC.test(sentence)) return false;
  if (WARDROBE_STYLE_VERB.test(sentence) && WARDROBE_OWNED_REFERENCE.test(sentence)) return true;
  return WARDROBE_COMPOSE_AROUND.test(sentence) && WARDROBE_COMPOSE_VERB.test(sentence);
}

/**
 * True when the customer asked to style the anchored item with clothing they
 * already own (the pre-filled request or a natural rewording). Pure and
 * deterministic; callers must ALSO require a commerce-product anchor
 * ({@link isCommerceProductAnchored}) and the existing CTL gates.
 */
export function isStyleWithMyWardrobeRequest(message: string): boolean {
  if (typeof message !== 'string') return false;
  const text = message.trim();
  if (!text || text.length > 600) return false;
  if (WARDROBE_EXCLUDED.test(text)) return false;
  return text.split(/[.?!;\n]+/).some((sentence) => sentenceAsksStyleWithWardrobe(sentence));
}

/**
 * The turn is anchored to a prospective commerce product: the FOCUSED evidence
 * is the server-normalized `commerce_product` entry, labelled `discovered`
 * (never owned). Any other anchor (a Closet photo, a room item, a scan) keeps
 * its pre-existing routing.
 */
export function isCommerceProductAnchored(envelope: EliseVisualContextEnvelope | null | undefined): boolean {
  if (!envelope || !Array.isArray(envelope.evidence) || !envelope.focusedEvidenceId) return false;
  const focused = envelope.evidence.find((item) => item.evidenceId === envelope.focusedEvidenceId);
  return Boolean(focused && focused.sourceType === 'commerce_product' && focused.actorRelationship === 'discovered');
}

/**
 * Build the Complete the Look result, or null when there is no anchor whose
 * role can be composed around. Null is a normal outcome: the caller keeps the
 * pre-existing multi-look behaviour.
 */
export function buildCompleteTheLook(input: {
  focused: EliseFocusedItem;
  shortlist: EliseScoredCandidate[];
  census?: EliseClosetCensus | null;
}): EliseCompleteTheLook | null {
  const anchor = input.focused.candidate;
  if (!anchor) return null;
  // An ambiguous text match resolved no single item; building looks around a
  // guess would present it as the customer's choice.
  if (input.focused.resolution === 'closet_text_ambiguous' || input.focused.resolution === 'none') {
    return null;
  }
  const anchorRole = asRole(anchor.layeringRole);
  if (!anchorRole) return null;

  // Ownership is decided by the server-authorized relationship ONLY. The
  // anchor itself is never a pairing candidate.
  const owned = input.shortlist.filter(
    (scored) =>
      scored.candidate.actorRelationship === 'owned' &&
      scored.candidate.candidateId !== anchor.candidateId &&
      asRole(scored.candidate.layeringRole) !== null,
  );

  const census = input.census ?? null;
  const usedEarlier = new Set<string>();
  const looks: EliseCompleteTheLookLook[] = [];
  const seenOwnedSets = new Set<string>();

  COMPLETE_THE_LOOK_OCCASIONS.forEach((occasion, index) => {
    const look = buildLook({ index, occasion, anchorRole, owned, usedEarlier, census });
    // Two occasions that resolve to the same owned pieces are one outfit, not
    // two directions. Keep the first; never relabel a duplicate.
    const key = look.ownedItems.map((item) => item.candidateId).sort().join(',');
    if (key && seenOwnedSets.has(key)) return;
    if (key) seenOwnedSets.add(key);
    for (const item of look.ownedItems) usedEarlier.add(item.candidateId);
    looks.push(look);
  });

  const mode = looks.some((look) => look.ownedItems.length > 0) ? 'wardrobe' : 'generic';

  return {
    contractVersion: ELISE_COMPLETE_THE_LOOK_CONTRACT_VERSION,
    mode,
    anchor: {
      evidenceId: input.focused.evidenceId,
      actorRelationship: input.focused.actorRelationship,
      role: anchorRole,
      owned: input.focused.actorRelationship === 'owned',
    },
    looks: looks.slice(0, COMPLETE_THE_LOOK_LIMITS.looks).map((look, index) => ({
      ...look,
      lookId: `look_${index + 1}`,
    })),
  };
}

/**
 * Project the result onto the EXISTING multi-look contract, so a released
 * client renders the corrected looks without an app update. A look with no
 * owned piece has no card a released client could show, so it is omitted from
 * this projection (it stays in the full `completeTheLook` payload).
 */
export function completeTheLookToAdviceLooks(result: EliseCompleteTheLook): EliseAdviceLook[] {
  return result.looks
    .filter((look) => look.ownedItems.length > 0)
    .map((look) => ({
      lookId: look.lookId,
      label: look.occasion,
      candidateIds: look.ownedItems.map((item) => item.candidateId),
      missingPieceCodes: look.missingPieceCodes,
    }));
}

const OCCASION_LABEL: Record<EliseCompleteTheLookOccasion, string> = {
  casual: 'Casual',
  smart_casual: 'Smart casual',
  evening: 'Evening',
};

/**
 * Grounding block for the reasoning layer. Ids, roles and closed codes only --
 * no item text enters through this block (titles already reach the prompt via
 * the authorized-candidate block, under the same escaping).
 */
export function buildCompleteTheLookPromptBlock(
  result: EliseCompleteTheLook,
  escape: (value: string) => string,
): string[] {
  const lines: string[] = ['[COMPLETE THE LOOK — GROUNDED]'];
  lines.push(
    `anchor role=${escape(result.anchor.role)} relationship=${escape(result.anchor.actorRelationship)} ` +
      `ownedByCustomer=${result.anchor.owned}`,
    `mode=${result.mode}`,
  );
  for (const look of result.looks) {
    lines.push(
      `- ${escape(look.lookId)} occasion=${escape(OCCASION_LABEL[look.occasion])} ` +
        `owned=${escape(look.ownedItems.map((i) => `${i.candidateId}(${i.role})`).join(',') || 'none')} ` +
        `missing=${escape(look.missingCategoryHints.join(',') || 'none')} ` +
        `missingEvidence=${look.missingEvidenceIsExhaustive ? 'EXHAUSTIVE' : 'BOUNDED'}`,
    );
  }
  lines.push(
    'RULES:',
    '- Present these looks in this order, one short line or two each, named by occasion. Do not add looks.',
    '- Build every look around the anchor. Only the ids listed as owned may be described as the customer\'s own.',
    result.anchor.owned
      ? '- The anchor is owned by the customer.'
      : '- The anchor is NOT owned by the customer. Never say they already have it.',
    '- A missing piece is a suggestion to add. Unless missingEvidence=EXHAUSTIVE, do not say they do not own it.',
    result.mode === 'generic'
      ? '- mode=generic: no Closet piece could be used. Say these are general styling ideas and make no ownership claim.'
      : '- Mention owned pieces by what they are, never by id.',
    '- Do not name specific products, prices, merchants, stock or links. When a piece is missing, offer to show shopping options instead.',
    '[/COMPLETE THE LOOK — GROUNDED]',
  );
  return lines;
}
