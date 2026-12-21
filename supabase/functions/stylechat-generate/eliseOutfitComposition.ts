/**
 * Build 42 — Elise Advanced Outfit Intelligence V1: outfit-level compatibility
 * and role-aware composition (Intelligence A, B, C, G, H).
 *
 * EXTENDS, never replaces:
 *   - pairwise garment compatibility is the existing deterministic scorer
 *     (`scoreWardrobeCompatibility`); this module aggregates it across a whole
 *     outfit instead of re-implementing colour / silhouette / material logic;
 *   - roles, required roles, conflicts and wearing order are the Complete the
 *     Look taxonomy (`requiredRolesFor`, `ROLE_CONFLICTS`, `ROLE_ORDER`);
 *   - ownership is the server-authorized `actorRelationship` on the shortlist
 *     candidates that retrieval already actor-scoped;
 *   - gap provenance is the existing census predicates.
 *
 * What it adds:
 *   1. Outfit-level evaluation with explicit UNKNOWN handling -- a dimension
 *      with no evidence on either side is excluded from the total and recorded,
 *      never scored as if it were known.
 *   2. Hard structural constraints (duplicate garment, role occupancy, role
 *      conflict, explicit customer exclusions) separated from soft aesthetic
 *      scores. A hard violation can never be outscored.
 *   3. Bounded beam-search composition (width B, K options per role, R <= 3
 *      required roles): at most R * B * (K + 2) states, each evaluated in
 *      O(n^2) for n <= 6 components. No unrestricted combinatorial search.
 *   4. Three strategies -- Wardrobe First, Wardrobe Elevation, Style
 *      Discovery -- with a signature-based diversity check so the looks are
 *      genuinely different rather than the same outfit relabelled.
 *   5. Gap prioritisation that distinguishes a confirmed gap from an outfit
 *      gap, a potential addition and an unknown wardrobe state.
 *
 * Pure and deterministic: no model call, no network, no clock, no randomness.
 */

import type {
  EliseClosetCensus,
  EliseFocusedItem,
  EliseScoredCandidate,
  EliseWardrobeCandidate,
} from './eliseAdviceTypes.ts';
import { scoreWardrobeCompatibility } from './eliseCompatibilityScoring.ts';
import {
  type CompleteTheLookRole,
  KNOWN_ROLES,
  ROLE_CONFLICTS,
  ROLE_ORDER,
  requiredRolesFor,
} from './eliseCompleteTheLook.ts';
import { censusConfirmsRoleAbsent, censusShowsRolePresent } from './eliseClosetCensus.ts';
import type { EliseVtoStudioSlot } from './eliseVtoReplacementIntent.ts';
import {
  type OutfitComponent,
  type OutfitComponentSource,
  type OutfitDirection,
  type OutfitEvidenceStatus,
  type OutfitFitBand,
  type OutfitPrioritizedGap,
  type OutfitRequestMode,
  OUTFIT_INTELLIGENCE_LIMITS,
} from './eliseOutfitIntelligenceTypes.ts';

// ── Customer constraints (deterministic reading of the request) ──────────────

const COLOR_WORDS = [
  'black', 'white', 'cream', 'ivory', 'beige', 'tan', 'camel', 'brown', 'grey', 'gray', 'charcoal',
  'navy', 'blue', 'green', 'olive', 'khaki', 'red', 'burgundy', 'pink', 'purple', 'yellow',
  'orange', 'gold', 'silver',
] as const;

const ITEM_TERMS = [
  'heels', 'sneakers', 'trainers', 'jeans', 'shorts', 'skirt', 'skirts', 'dress', 'dresses',
  'boots', 'loafers', 'sandals', 'hoodie', 'leggings', 'blazer', 'tie',
] as const;

export interface OutfitCustomerConstraints {
  /** Colours the customer excluded. Hard. */
  excludedColors: string[];
  /** Item words the customer excluded ("no heels"). Hard. */
  excludedTerms: string[];
  /** Colours the customer asked for. Mandatory for a purchase requirement only. */
  requestedColors: string[];
  requestMode: OutfitRequestMode;
}

const OWNED_ONLY =
  /\b(?:without\s+buying|no\s+shopping|closet\s+only|wardrobe\s+only|only\s+(?:from\s+)?(?:my\s+)?(?:closet|wardrobe)|(?:clothes|things|pieces|items|what)\s+i\s+(?:already\s+)?(?:own|have)|already\s+own|from\s+my\s+(?:closet|wardrobe)|from\s+what\s+i\s+(?:own|have))\b/i;
const SHOPPING_ONLY =
  /\b(?:shopping\s+(?:options\s+)?only|only\s+(?:new|shopping)|new\s+pieces\s+only|only\s+new\s+pieces|not\s+from\s+my\s+(?:closet|wardrobe)|without\s+(?:using\s+)?my\s+(?:closet|wardrobe|clothes)|don'?t\s+use\s+my\s+(?:closet|wardrobe))\b/i;

export function readOutfitCustomerConstraints(message: string): OutfitCustomerConstraints {
  const text = typeof message === 'string' ? message.slice(0, 600).toLowerCase() : '';
  const excludedColors = new Set<string>();
  const excludedTerms = new Set<string>();
  const negation = /\b(?:no|not|avoid|avoiding|without|except|nothing)\s+(?:any\s+|more\s+)?([a-z-]+)/g;
  for (const match of text.matchAll(negation)) {
    const word = match[1];
    if ((COLOR_WORDS as readonly string[]).includes(word)) excludedColors.add(word === 'gray' ? 'grey' : word);
    if ((ITEM_TERMS as readonly string[]).includes(word)) excludedTerms.add(word);
  }
  const requested = new Set<string>();
  for (const color of COLOR_WORDS) {
    const normal = color === 'gray' ? 'grey' : color;
    if (excludedColors.has(normal)) continue;
    if (new RegExp(`\\b${color}\\b`).test(text)) requested.add(normal);
  }
  // Shopping-only is checked FIRST: its negated phrases ("not from my closet")
  // contain the owned-only phrase ("from my closet") verbatim.
  const shoppingOnly = SHOPPING_ONLY.test(text);
  const ownedOnly = !shoppingOnly && OWNED_ONLY.test(text);
  return {
    excludedColors: [...excludedColors].slice(0, 6),
    excludedTerms: [...excludedTerms].slice(0, 6),
    requestedColors: [...requested].slice(0, 4),
    requestMode: ownedOnly ? 'owned_only' : shoppingOnly ? 'shopping_only' : 'balanced',
  };
}

// ── Evaluation context ────────────────────────────────────────────────────────

export interface OutfitScoringContext {
  occasionTokens: string[];
  seasonTokens: string[];
  signatureStyleTokens: string[];
  constraints: OutfitCustomerConstraints;
}

export type OutfitDimension =
  | 'color'
  | 'silhouette'
  | 'texture'
  | 'pattern'
  | 'formality'
  | 'occasion'
  | 'season'
  | 'personalStyle'
  | 'completeness';

/**
 * Initial weights are ENGINEERING HYPOTHESES, not empirically validated
 * values. Rationale: completeness and colour carry the most perceptible
 * outfit failures; formality and occasion carry dress-code fit; texture,
 * pattern and season are secondary signals whose metadata is sparse in the
 * Closet today. Unknown dimensions are dropped and the remaining weights
 * renormalised, so sparse metadata cannot drag a look down.
 */
export const OUTFIT_DIMENSION_WEIGHTS: Record<OutfitDimension, number> = {
  color: 0.18,
  silhouette: 0.12,
  texture: 0.08,
  pattern: 0.06,
  formality: 0.12,
  occasion: 0.12,
  season: 0.06,
  personalStyle: 0.08,
  completeness: 0.18,
};

export interface OutfitEvaluation {
  valid: boolean;
  hardViolations: string[];
  dimensions: Record<OutfitDimension, number | null>;
  unknownDimensions: OutfitDimension[];
  /** Weighted mean over KNOWN dimensions only, rounded to 3 dp. */
  total: number;
  /** Mean per-component share of known core attributes (role, colour, formality, material). */
  evidenceQuality: number;
  /**
   * Share (0..1) of the total dimension weight that rested on KNOWN evidence.
   * Ranking multiplies by it, so a look cannot win by having less evidence:
   * dropping unknown dimensions keeps the total honest, but on its own it
   * would let an all-concept look (completeness only) outscore real pieces.
   */
  evidenceCoverage: number;
  band: OutfitFitBand;
  rationale: string[];
  warnings: string[];
}

const SINGLE_OCCUPANCY = new Set<CompleteTheLookRole>(['base', 'mid', 'outer', 'bottom', 'shoe', 'one_piece']);

export function asOutfitRole(value: string | null | undefined): CompleteTheLookRole | null {
  return value && KNOWN_ROLES.has(value as CompleteTheLookRole) ? (value as CompleteTheLookRole) : null;
}

function formalityLevel(value: string | null): number | null {
  if (!value) return null;
  const v = value.toLowerCase();
  if (/black\s*tie|formal|evening|cocktail|dressy|gala/.test(v)) return 3;
  if (/smart|business|office|work|polished|tailored/.test(v)) return 2;
  if (/casual|relaxed|street|sport|athleisure|weekend|lounge/.test(v)) return 1;
  return null;
}

function isPatterned(c: EliseWardrobeCandidate): boolean | null {
  if (!c.patterns.length) return null;
  return c.patterns.some((p) => !/^(?:solid|plain|none)$/i.test(p.trim()));
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function textOf(c: EliseWardrobeCandidate): string {
  return [c.title, c.category, c.subcategory, ...c.styleAttributes]
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
    .toLowerCase()
    .slice(0, 400);
}

function tokenOverlap(tokens: string[], values: string[]): number | null {
  if (!tokens.length || !values.length) return null;
  const set = new Set(values.map((v) => v.toLowerCase()));
  const hits = tokens.filter((t) => set.has(t.toLowerCase()) || [...set].some((v) => v.includes(t.toLowerCase()))).length;
  return Math.min(1, hits / tokens.length);
}

function componentEvidence(c: EliseWardrobeCandidate): number {
  const known = [
    Boolean(asOutfitRole(c.layeringRole)),
    c.colors.length > 0 || c.colorFamilies.length > 0,
    Boolean(c.formality),
    c.materials.length > 0,
  ].filter(Boolean).length;
  return known / 4;
}

/** Hard constraints. Any violation makes the outfit ineligible, regardless of score. */
export function outfitHardViolations(
  pieces: Array<{ candidate: EliseWardrobeCandidate | null; role: CompleteTheLookRole }>,
  constraints: OutfitCustomerConstraints,
): string[] {
  const violations: string[] = [];
  const ids = new Set<string>();
  const roles: CompleteTheLookRole[] = [];
  for (const piece of pieces) {
    if (piece.candidate) {
      if (ids.has(piece.candidate.candidateId)) violations.push('duplicate_garment');
      ids.add(piece.candidate.candidateId);
      const colors = piece.candidate.colors.map((x) => x.toLowerCase().replace('gray', 'grey'));
      if (constraints.excludedColors.some((ex) => colors.some((col) => col.includes(ex)))) {
        violations.push('customer_excluded_color');
      }
      const text = textOf(piece.candidate);
      if (constraints.excludedTerms.some((term) => new RegExp(`\\b${term.replace(/s$/, '')}s?\\b`).test(text))) {
        violations.push('customer_excluded_item');
      }
    }
    if (SINGLE_OCCUPANCY.has(piece.role) && roles.includes(piece.role)) violations.push('role_occupied_twice');
    if ((ROLE_CONFLICTS[piece.role] ?? []).some((other) => roles.includes(other))) violations.push('role_conflict');
    roles.push(piece.role);
  }
  return [...new Set(violations)];
}

/**
 * Evaluate a whole outfit. `pieces` includes the anchor (if any) and every
 * filled component; `requiredCount`/`filledRequired` drive completeness.
 * Concepts (candidate null) count for structure and completeness only.
 */
export function evaluateOutfit(input: {
  pieces: Array<{ candidate: EliseWardrobeCandidate | null; role: CompleteTheLookRole }>;
  requiredCount: number;
  filledRequired: number;
  ctx: OutfitScoringContext;
}): OutfitEvaluation {
  const hardViolations = outfitHardViolations(input.pieces, input.ctx.constraints);
  const real = input.pieces.map((p) => p.candidate).filter((c): c is EliseWardrobeCandidate => Boolean(c));
  const rationale: string[] = [];
  const warnings: string[] = [];

  const colorPairs: number[] = [];
  const silhouettePairs: number[] = [];
  const texturePairs: number[] = [];
  const pairReasons = new Set<string>();
  for (let i = 0; i < real.length; i += 1) {
    for (let j = i + 1; j < real.length; j += 1) {
      const a = real[i];
      const b = real[j];
      const pair = scoreWardrobeCompatibility({ focus: a, candidate: b, intent: 'build_outfit' });
      for (const r of pair.reasons) pairReasons.add(r);
      const colorKnown = (a.colors.length || a.colorFamilies.length) && (b.colors.length || b.colorFamilies.length);
      if (colorKnown) colorPairs.push(pair.dimensions.colorHarmony);
      if (a.proportionRole && b.proportionRole) silhouettePairs.push(pair.dimensions.silhouetteBalance);
      if (a.materials.length && b.materials.length) {
        // Different-but-known materials are depth, not a mismatch: floor at 0.55.
        texturePairs.push(Math.max(0.55, pair.dimensions.materialTexture));
      }
    }
  }

  const color = mean(colorPairs);
  if (color !== null) {
    const families = real.map((c) => c.colorFamilies);
    const neutralCount = families.filter((f) => f.includes('neutral')).length;
    if (pairReasons.has('monochromatic_or_tonal')) rationale.push('tonal_palette');
    if (neutralCount >= Math.ceil(real.length / 2)) rationale.push('neutral_foundation');
    if (pairReasons.has('contrast_possible')) {
      rationale.push(neutralCount > 0 ? 'intentional_contrast_with_neutral' : 'bold_contrast');
    }
  }

  let silhouette = mean(silhouettePairs);
  const proportions = real.map((c) => c.proportionRole).filter((p): p is string => Boolean(p));
  if (proportions.includes('volume') && proportions.includes('streamlined')) rationale.push('proportion_balance');
  if (proportions.length >= 2 && proportions.every((p) => p === 'volume')) {
    // Oversized-on-oversized is a legitimate aesthetic: flag, never reject.
    warnings.push('all_volume_intentional');
    silhouette = silhouette === null ? null : Math.max(silhouette, 0.55);
  }

  const texture = mean(texturePairs);
  if (texture !== null && texture >= 0.6) rationale.push('texture_depth');

  const patternFlags = real.map(isPatterned).filter((p): p is boolean => p !== null);
  let pattern: number | null = null;
  if (patternFlags.length) {
    const patterned = patternFlags.filter(Boolean).length;
    if (patterned <= 1) pattern = 0.85;
    else if (patterned === 2) {
      pattern = 0.62;
      rationale.push('pattern_mix');
    } else {
      pattern = 0.45;
      warnings.push('pattern_heavy');
    }
  }

  const levels = real.map((c) => formalityLevel(c.formality)).filter((l): l is number => l !== null);
  let formality: number | null = null;
  if (levels.length >= 2) {
    const spread = Math.max(...levels) - Math.min(...levels);
    if (spread === 0) {
      formality = 0.9;
      rationale.push('formality_consistent');
    } else if (spread === 1) {
      formality = 0.72;
      rationale.push('smart_casual_mix');
    } else {
      // High/low mixing is a styling choice; surfaced, not rejected.
      formality = 0.5;
      warnings.push('intentional_high_low_mix');
    }
  }

  const occasionScores = real
    .map((c) =>
      tokenOverlap(input.ctx.occasionTokens, [...c.occasions, ...c.styleAttributes, c.formality ?? ''].filter(Boolean))
    )
    .filter((v): v is number => v !== null);
  const occasion = input.ctx.occasionTokens.length ? mean(occasionScores) : null;
  if (occasion !== null && occasion >= 0.5) rationale.push('occasion_aligned');

  const seasonScores = real
    .map((c) => tokenOverlap(input.ctx.seasonTokens, c.seasons))
    .filter((v): v is number => v !== null);
  const season = input.ctx.seasonTokens.length ? mean(seasonScores) : null;
  if (season !== null && season >= 0.5) rationale.push('season_appropriate');

  const styleScores = real
    .map((c) =>
      tokenOverlap(input.ctx.signatureStyleTokens, [...c.styleAttributes, ...c.colors, c.silhouette ?? ''].filter(Boolean))
    )
    .filter((v): v is number => v !== null);
  const personalStyle = input.ctx.signatureStyleTokens.length ? mean(styleScores) : null;
  if (personalStyle !== null && personalStyle >= 0.4) rationale.push('signature_style_affinity');

  const completeness = input.requiredCount > 0 ? input.filledRequired / input.requiredCount : 1;
  if (completeness >= 1) rationale.push('complete_outfit');

  const dimensions: Record<OutfitDimension, number | null> = {
    color,
    silhouette,
    texture,
    pattern,
    formality,
    occasion,
    season,
    personalStyle,
    completeness,
  };
  let weightSum = 0;
  let weighted = 0;
  const unknownDimensions: OutfitDimension[] = [];
  for (const key of Object.keys(OUTFIT_DIMENSION_WEIGHTS) as OutfitDimension[]) {
    const value = dimensions[key];
    if (value === null || !Number.isFinite(value)) {
      unknownDimensions.push(key);
      continue;
    }
    weightSum += OUTFIT_DIMENSION_WEIGHTS[key];
    weighted += OUTFIT_DIMENSION_WEIGHTS[key] * value;
  }
  const total = weightSum > 0 ? Math.round((weighted / weightSum) * 1000) / 1000 : 0;
  const evidenceQuality = real.length ? mean(real.map(componentEvidence)) ?? 0 : 0;

  const evidenceCoverage = Math.round(weightSum * 1000) / 1000;
  let band: OutfitFitBand = total >= 0.72 ? 'strong' : total >= 0.58 ? 'good' : 'tentative';
  // No garment-to-garment evidence at all (e.g. a look of styling concepts):
  // there is nothing to support a confident band (no false precision).
  if (color === null && silhouette === null && texture === null && formality === null && band !== 'tentative') {
    band = 'tentative';
    warnings.push('fit_not_assessable_from_evidence');
  }
  // Sparse evidence cannot support a confident band (no false precision).
  if (evidenceQuality < 0.4 && band !== 'tentative') {
    band = 'tentative';
    warnings.push('limited_attribute_evidence');
  }
  if (unknownDimensions.length >= 6) warnings.push('most_dimensions_unknown');

  return {
    valid: hardViolations.length === 0,
    hardViolations,
    dimensions,
    unknownDimensions,
    total,
    evidenceQuality: Math.round(evidenceQuality * 1000) / 1000,
    evidenceCoverage,
    band,
    rationale: [...new Set(rationale)].slice(0, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes),
    warnings: [...new Set(warnings)].slice(0, OUTFIT_INTELLIGENCE_LIMITS.reasonCodes),
  };
}

// ── Composition ──────────────────────────────────────────────────────────────

export const VTO_SLOT_BY_ROLE: Partial<Record<CompleteTheLookRole, EliseVtoStudioSlot>> = {
  base: 'top',
  bottom: 'bottom',
  one_piece: 'full_body',
};

function sourceFor(c: EliseWardrobeCandidate): OutfitComponentSource {
  switch (c.actorRelationship) {
    case 'owned':
      return 'owned';
    case 'saved':
      return 'saved';
    case 'shared':
      return 'shared';
    default:
      return 'scanned';
  }
}

export function toComponent(
  role: CompleteTheLookRole,
  candidate: EliseWardrobeCandidate | null,
  source?: OutfitComponentSource,
): OutfitComponent {
  const slot = VTO_SLOT_BY_ROLE[role] ?? null;
  return {
    role,
    source: source ?? (candidate ? sourceFor(candidate) : 'styling_concept'),
    candidateId: candidate ? candidate.candidateId.slice(0, OUTFIT_INTELLIGENCE_LIMITS.idLength) : null,
    relationship: candidate ? candidate.actorRelationship : null,
    vtoSlot: slot,
    // A concept has no garment to render; only a real garment in a supported
    // Studio slot is renderable. Eligibility of THAT garment stays with the
    // existing VTO authority at explicit Try It On time.
    vtoStatus: candidate && slot ? 'renderable_slot' : candidate ? 'not_renderable' : 'not_evaluated',
  };
}

interface BeamState {
  picks: Array<{ role: CompleteTheLookRole; candidate: EliseWardrobeCandidate | null }>;
  filledRequired: number;
  missing: CompleteTheLookRole[];
  concepts: CompleteTheLookRole[];
  evaluation: OutfitEvaluation | null;
  score: number;
  signature: string;
}

export interface ComposeInput {
  anchor: EliseWardrobeCandidate | null;
  anchorRole: CompleteTheLookRole | null;
  /** Scored, actor-authorized candidates this strategy may draw from. */
  pool: EliseScoredCandidate[];
  ctx: OutfitScoringContext;
  /** Fill an unfillable required role with a styling concept instead of leaving it missing. */
  conceptsForMissing: boolean;
  direction: OutfitDirection;
  /** Prefer states whose signature differs from these (diversity). */
  avoidSignatures?: string[];
}

export interface ComposeResult {
  pieces: Array<{ role: CompleteTheLookRole; candidate: EliseWardrobeCandidate | null }>;
  missingRoles: CompleteTheLookRole[];
  conceptRoles: CompleteTheLookRole[];
  evaluation: OutfitEvaluation;
  signature: string;
  statesEvaluated: number;
}

export function outfitSignature(
  picks: Array<{ role: CompleteTheLookRole; candidate: EliseWardrobeCandidate | null }>,
  extraConceptRoles: CompleteTheLookRole[] = [],
): string {
  const ids = picks.filter((p) => p.candidate).map((p) => p.candidate!.candidateId).sort();
  const concepts = [
    ...picks.filter((p) => !p.candidate).map((p) => `concept:${p.role}`),
    ...extraConceptRoles.map((r) => `concept:${r}`),
  ].sort();
  return [...ids, ...concepts].join('|');
}

/** Jaccard distance over non-anchor component ids/concepts. 1 = fully distinct. */
export function signatureDistance(a: string, b: string): number {
  const sa = new Set(a.split('|').filter(Boolean));
  const sb = new Set(b.split('|').filter(Boolean));
  if (!sa.size && !sb.size) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter += 1;
  return 1 - inter / (sa.size + sb.size - inter);
}

function directionBonus(
  direction: OutfitDirection,
  pieces: Array<{ candidate: EliseWardrobeCandidate | null }>,
): number {
  const real = pieces.map((p) => p.candidate).filter((c): c is EliseWardrobeCandidate => Boolean(c));
  if (direction === 'as_requested' || !real.length) return 0;
  const levels = real.map((c) => formalityLevel(c.formality)).filter((l): l is number => l !== null);
  const avg = mean(levels);
  switch (direction) {
    case 'elevated_formality':
      return avg === null ? 0 : (avg - 1.5) * 0.08;
    case 'relaxed_formality':
      return avg === null ? 0 : (1.5 - avg) * 0.08;
    case 'tonal': {
      const fams = real.map((c) => c.colorFamilies[0]).filter(Boolean);
      return fams.length > 1 && new Set(fams).size === 1 ? 0.06 : 0;
    }
    case 'contrast': {
      const fams = real.map((c) => c.colorFamilies[0]).filter(Boolean);
      return new Set(fams).size >= 2 ? 0.06 : 0;
    }
  }
}

function roleCandidates(
  role: CompleteTheLookRole,
  pool: EliseScoredCandidate[],
  anchor: EliseWardrobeCandidate | null,
  taken: Set<string>,
): EliseWardrobeCandidate[] {
  return pool
    .filter((s) => asOutfitRole(s.candidate.layeringRole) === role && !taken.has(s.candidate.candidateId))
    .filter((s) => !anchor || s.candidate.candidateId !== anchor.candidateId)
    .map((s) => ({ c: s.candidate, total: Number.isFinite(s.score.total) ? s.score.total : 0 }))
    .sort((a, b) => b.total - a.total || (a.c.candidateId < b.c.candidateId ? -1 : 1))
    .slice(0, OUTFIT_INTELLIGENCE_LIMITS.perRoleCandidates)
    .map((x) => x.c);
}

/**
 * Bounded beam search over the required roles around the anchor.
 * Returns null only when no structurally valid outfit exists at all.
 */
export function composeOutfit(input: ComposeInput): ComposeResult | null {
  const required: CompleteTheLookRole[] = input.anchorRole
    ? requiredRolesFor(input.anchorRole)
    : ['base', 'bottom', 'shoe'];
  const base: BeamState = {
    picks: input.anchor && input.anchorRole ? [{ role: input.anchorRole, candidate: input.anchor }] : [],
    filledRequired: 0,
    missing: [],
    concepts: [],
    evaluation: null,
    score: 0,
    signature: '',
  };
  let beam: BeamState[] = [base];
  let statesEvaluated = 0;

  const scoreState = (state: BeamState): BeamState => {
    statesEvaluated += 1;
    const evaluation = evaluateOutfit({
      pieces: state.picks,
      requiredCount: required.length,
      filledRequired: state.filledRequired,
      ctx: input.ctx,
    });
    const nonAnchor = state.picks.filter((p) => p.candidate && p.candidate !== input.anchor);
    const owned = nonAnchor.filter((p) => p.candidate!.actorRelationship === 'owned').length;
    const utilization = nonAnchor.length ? owned / nonAnchor.length : 0;
    const signature = outfitSignature(
      state.picks.filter((p) => p.candidate !== input.anchor),
      [],
    );
    const diversityPenalty = (input.avoidSignatures ?? []).some((s) => signatureDistance(s, signature) < 0.5)
      ? 0.25
      : 0;
    // Real pieces are preferred over concepts: each concept costs a little, and
    // the total is weighted by how much of it rests on known evidence.
    const conceptPenalty = state.picks.filter((p) => !p.candidate).length * 0.05;
    const score = evaluation.valid
      ? evaluation.total * (0.5 + 0.5 * evaluation.evidenceCoverage) + utilization * 0.05 +
        directionBonus(input.direction, state.picks) - diversityPenalty - conceptPenalty
      : -1;
    return { ...state, evaluation, score, signature };
  };

  for (const role of required) {
    const next: BeamState[] = [];
    for (const state of beam) {
      const filledRoles = new Set(state.picks.map((p) => p.role));
      // A one-piece already covers base and bottom; an anchor never doubles its role.
      if (filledRoles.has(role) || (ROLE_CONFLICTS[role] ?? []).some((r) => filledRoles.has(r))) {
        next.push(state);
        continue;
      }
      const taken = new Set(state.picks.filter((p) => p.candidate).map((p) => p.candidate!.candidateId));
      const options = roleCandidates(role, input.pool, input.anchor, taken);
      for (const candidate of options) {
        next.push(scoreState({
          ...state,
          picks: [...state.picks, { role, candidate }],
          filledRequired: state.filledRequired + 1,
        }));
      }
      // One-piece substitution when both base and bottom are still open.
      if (role === 'base' && required.includes('bottom') && !filledRoles.has('bottom')) {
        for (const dress of roleCandidates('one_piece', input.pool, input.anchor, taken)) {
          next.push(scoreState({
            ...state,
            picks: [...state.picks, { role: 'one_piece', candidate: dress }],
            filledRequired: state.filledRequired + 2,
          }));
        }
      }
      if (input.conceptsForMissing) {
        next.push(scoreState({
          ...state,
          picks: [...state.picks, { role, candidate: null }],
          filledRequired: state.filledRequired + 1,
          concepts: [...state.concepts, role],
        }));
      }
      next.push(scoreState({ ...state, missing: [...state.missing, role] }));
    }
    beam = next
      .sort((a, b) => b.score - a.score || (a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : 0))
      .slice(0, OUTFIT_INTELLIGENCE_LIMITS.beamWidth);
  }

  // Optional outer layer: an OWNED outer piece is added only when it scores
  // better than leaving it out (the unextended state stays in the beam). Never
  // a concept, so it can never manufacture a purchase.
  if (input.anchorRole !== 'outer') {
    const next: BeamState[] = [];
    for (const state of beam) {
      next.push(state);
      if (state.picks.some((p) => p.role === 'outer')) continue;
      const taken = new Set(state.picks.filter((p) => p.candidate).map((p) => p.candidate!.candidateId));
      for (const candidate of roleCandidates('outer', input.pool, input.anchor, taken)) {
        next.push(scoreState({ ...state, picks: [...state.picks, { role: 'outer', candidate }] }));
      }
    }
    beam = next
      .sort((a, b) => b.score - a.score || (a.signature < b.signature ? -1 : a.signature > b.signature ? 1 : 0))
      .slice(0, OUTFIT_INTELLIGENCE_LIMITS.beamWidth);
  }

  const best = beam.find((s) => s.evaluation?.valid) ?? null;
  if (!best) return null;
  const finalState = best.evaluation ? best : scoreState(best);
  const pieces = [...finalState.picks].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
  return {
    pieces,
    missingRoles: [...finalState.missing].sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b)),
    conceptRoles: finalState.concepts,
    evaluation: finalState.evaluation!,
    signature: finalState.signature,
    statesEvaluated,
  };
}

/** Pick Style Discovery's direction from the Wardrobe First look. */
export function chooseDiscoveryDirection(pieces: Array<{ candidate: EliseWardrobeCandidate | null }>): OutfitDirection {
  const real = pieces.map((p) => p.candidate).filter((c): c is EliseWardrobeCandidate => Boolean(c));
  const levels = real.map((c) => formalityLevel(c.formality)).filter((l): l is number => l !== null);
  const avg = mean(levels);
  if (avg !== null) return avg >= 2 ? 'relaxed_formality' : 'elevated_formality';
  const fams = real.map((c) => c.colorFamilies[0]).filter(Boolean);
  return fams.length > 1 && new Set(fams).size === 1 ? 'contrast' : 'tonal';
}

export function evidenceStatusFor(input: {
  wardrobeUnavailable: boolean;
  evaluation: OutfitEvaluation | null;
  missingCount: number;
}): OutfitEvidenceStatus {
  if (input.wardrobeUnavailable) return 'unavailable';
  if (!input.evaluation) return 'insufficient';
  if (input.evaluation.evidenceQuality < 0.4) return 'insufficient';
  if (input.missingCount > 0 || input.evaluation.unknownDimensions.length > 4) return 'partial';
  return 'complete';
}

// ── Gap prioritisation (Intelligence G) ─────────────────────────────────────

const GAP_ROLE_PRIORITY: CompleteTheLookRole[] = ['shoe', 'bottom', 'base', 'one_piece', 'outer', 'mid', 'accessory'];
const CLASS_RANK = { confirmed_gap: 0, outfit_gap: 1, potential_addition: 2, unknown: 3 } as const;

export function prioritizeOutfitGaps(input: {
  candidateRoles: CompleteTheLookRole[];
  wardrobeFirstMissing: CompleteTheLookRole[];
  ownedPool: EliseScoredCandidate[];
  census: EliseClosetCensus | null;
  wardrobeUnavailable: boolean;
  message: string;
}): OutfitPrioritizedGap[] {
  const text = input.message.toLowerCase();
  const out: OutfitPrioritizedGap[] = [];
  for (const role of [...new Set(input.candidateRoles)]) {
    // Proven present in the Closet: the role exists and simply did not rank.
    // That is a ranking outcome, not a gap (section 26).
    if (input.census?.exhaustive && censusShowsRolePresent(input.census, role)) continue;
    const complements = new Set(requiredRolesFor(role));
    const pairsWithOwnedCount = new Set(
      input.ownedPool
        .filter((s) => {
          const r = asOutfitRole(s.candidate.layeringRole);
          return r !== null && complements.has(r);
        })
        .map((s) => s.candidate.candidateId),
    ).size;
    const reasonCodes: string[] = [];
    let classification: OutfitPrioritizedGap['classification'];
    if (input.wardrobeUnavailable) {
      classification = 'unknown';
      reasonCodes.push('wardrobe_evidence_unavailable');
    } else if (censusConfirmsRoleAbsent(input.census, role)) {
      classification = 'confirmed_gap';
      reasonCodes.push('census_confirms_absent');
    } else if (input.wardrobeFirstMissing.includes(role)) {
      classification = 'outfit_gap';
      reasonCodes.push('missing_from_selected_outfit', 'not_proven_absent_from_closet');
    } else {
      classification = 'potential_addition';
      reasonCodes.push('optional_upgrade');
    }
    if (pairsWithOwnedCount >= 3) reasonCodes.push('high_versatility');
    out.push({ role, classification, pairsWithOwnedCount, reasonCodes: reasonCodes.slice(0, 8) });
  }
  const explicit = (role: CompleteTheLookRole): number => {
    const words: Record<CompleteTheLookRole, RegExp> = {
      shoe: /\b(shoe|shoes|boots?|heels?|sneakers?|loafers?|footwear)\b/,
      bottom: /\b(trousers?|pants|jeans|skirts?|bottoms?|chinos?)\b/,
      base: /\b(tops?|shirts?|blouses?|tees?|t-shirts?)\b/,
      one_piece: /\b(dress|dresses|jumpsuits?)\b/,
      outer: /\b(jackets?|coats?|blazers?|outerwear)\b/,
      mid: /\b(sweaters?|knit|cardigans?|knitwear)\b/,
      accessory: /\b(bags?|accessor(?:y|ies)|belts?|jewel(?:le)?ry|scarf|scarves)\b/,
    };
    return words[role].test(text) ? 0 : 1;
  };
  return out
    .sort((a, b) =>
      explicit(a.role) - explicit(b.role) ||
      CLASS_RANK[a.classification] - CLASS_RANK[b.classification] ||
      b.pairsWithOwnedCount - a.pairsWithOwnedCount ||
      GAP_ROLE_PRIORITY.indexOf(a.role) - GAP_ROLE_PRIORITY.indexOf(b.role)
    )
    .slice(0, OUTFIT_INTELLIGENCE_LIMITS.prioritizedGaps);
}

/** Owned pool for Wardrobe First: server-authorized owned candidates only. */
export function ownedPool(shortlist: EliseScoredCandidate[], focused: EliseFocusedItem): EliseScoredCandidate[] {
  return shortlist.filter(
    (s) =>
      s.candidate.actorRelationship === 'owned' &&
      s.candidate.candidateId !== focused.candidate?.candidateId &&
      asOutfitRole(s.candidate.layeringRole) !== null,
  );
}
