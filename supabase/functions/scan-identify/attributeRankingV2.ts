/**
 * Scanner Contextual Intelligence V2 — attribute-aware matching, match classes,
 * recommendation labels and result grouping.
 *
 * Intelligence D (attribute-aware similarity), E (exact vs alternative),
 * F (recommendation metadata), G (diversity / dedup), H (retailer neutrality).
 *
 * Inputs are the offers the existing commerce pipeline already returned and
 * ranked. Nothing here calls a provider or a model.
 *
 * Retailer neutrality (hard rule, tested):
 *   - No input from `source`/retailer identity, commission, sponsorship or
 *     affiliate fields reaches any score, tier or label. Merchant identity is
 *     used only to GROUP the same product sold by different merchants so every
 *     option is preserved, never to prefer one.
 *   - Ties keep the existing pipeline order (stable sort on original index).
 *
 * Truthfulness rules (tested):
 *   - `verified_exact` only when the existing match-confidence authority says
 *     so (which requires verified product identity). A strong visual match is
 *     never called exact.
 *   - A price comparison needs two prices in the SAME provider-declared
 *     currency. Missing or undeclared currency means no value label.
 *   - Availability is always `not_verified`: a listing existing is not stock.
 *   - "Elevated" is never inferred from a higher price.
 */
import type { RecommendedProduct } from './shoppingProvider.ts';
import { classifyDestination, normalizeUrl } from './shoppingProvider.ts';
import { normalizeCurrencyCode } from './offerCurrency.ts';
import { normalizeCommerceCategoryText } from './commerceRelevanceAgreement.ts';
import { annotateMatchConfidence, type MatchConfidenceContext } from './matchConfidence.ts';
import { brandKey, listingBrandVerdict } from './listingBrandIdentity.ts';
import {
  AESTHETIC_VOCAB,
  canonicalColorWord,
  COLOR_WORDS,
  CONSTRUCTION_VOCAB,
  firstVocab,
  FORMALITY_VOCAB,
  GARMENT_TYPE_VOCAB,
  type GarmentAttributesV2,
  MATERIAL_VOCAB,
  matchVocab,
  PATTERN_VOCAB,
  PROPORTION_VOCAB,
  SILHOUETTE_VOCAB,
  SURFACE_VOCAB,
  valuesOf,
} from './fashionAttributesV2.ts';
import type { Constraint, ConstraintGroup, RefinementPlan } from './discoveryIntentV2.ts';
import { V2_LIMITS } from './contextualIntelligenceV2Config.ts';

export type MatchClassV2 =
  | 'verified_exact'
  | 'strong_visual_match'
  | 'same_silhouette'
  | 'similar_color_or_texture'
  | 'similar_aesthetic'
  | 'category_alternative'
  | 'unsupported';

export type RecommendationLabel =
  | 'closest_match'
  | 'affordable_alternative'
  | 'same_silhouette'
  | 'same_aesthetic'
  | 'pre_owned_alternative'
  | 'brand_alternative'
  | 'best_value';

export type Dimension =
  | 'garment_type'
  | 'color'
  | 'silhouette'
  | 'proportion'
  | 'pattern'
  | 'surface'
  | 'material'
  | 'construction'
  | 'aesthetic'
  | 'formality'
  | 'brand';

export type ProductProfile = {
  category: string | null;
  garmentType: string | null;
  colors: string[];
  silhouettes: string[];
  proportions: string[];
  patterns: string[];
  surfaces: string[];
  materials: string[];
  construction: string[];
  aesthetics: string[];
  formality: string[];
  resale: boolean;
  price: { amount: number; currency: string | null } | null;
  destination: 'direct' | 'search_handoff' | 'invalid';
};

export type MatchExplanation = {
  index: number;
  productId: string | null;
  matchClass: MatchClassV2;
  /** Diagnostic 0-100 attribute agreement. Not a probability; never "% match". */
  attributeScore: number;
  agreed: Dimension[];
  conflicts: Dimension[];
  unknown: Dimension[];
  labels: RecommendationLabel[];
  price: { known: boolean; currency: string | null };
  availability: 'not_verified';
  destination: ProductProfile['destination'];
  provenance: 'retail' | 'resale' | 'unspecified';
  groupKey: string | null;
};

export type ResultGroup = {
  kind: 'same_listing' | 'same_product_multiple_merchants' | 'variant_family';
  key: string;
  productIndexes: number[];
};

const RESALE_TEXT = /(?:^|[^a-z])(pre-?owned|second-?hand|used|resale|consign(?:ed|ment)|thrift(?:ed)?)(?:$|[^a-z])/i;
const SIZE_TOKENS = /\b(?:xxs|xs|s|m|l|xl|xxl|xxxl|\d{1,2}(?:\.\d)?|size\s*\S+|us\s*\d+|uk\s*\d+|eu\s*\d+)\b/gi;

function str(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function listingText(p: Record<string, unknown>): string {
  return [str(p.title), str(p.name), str(p.brand), str(p.type) === 'retail' || str(p.type) === 'similar' ? '' : str(p.type)]
    .join(' ')
    .toLowerCase();
}

function parseAmount(price: unknown): number | null {
  if (typeof price === 'number') return Number.isFinite(price) && price > 0 ? price : null;
  if (typeof price !== 'string') return null;
  const cleaned = price.trim().replace(/[^0-9.,]/g, '').replace(/,/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function profileProduct(product: unknown): ProductProfile {
  const p = product && typeof product === 'object' ? product as Record<string, unknown> : {};
  const text = listingText(p);
  const category = normalizeCommerceCategoryText(text) || null;
  const knownCategories = new Set(['outerwear', 'blazer', 'top', 'dress', 'pants', 'footwear', 'bag', 'accessory']);
  const amount = parseAmount(p.price);
  const currency = normalizeCurrencyCode(p.currency);
  const url = str(p.productUrl) || str(p.product_url) || str(p.url);
  return {
    category: category && knownCategories.has(category) ? category : null,
    garmentType: firstVocab(GARMENT_TYPE_VOCAB, text),
    colors: matchVocab(COLOR_WORDS, text, 3),
    silhouettes: matchVocab(SILHOUETTE_VOCAB, text, 3),
    proportions: matchVocab(PROPORTION_VOCAB, text, 3),
    patterns: matchVocab(PATTERN_VOCAB, text, 2),
    surfaces: matchVocab(SURFACE_VOCAB, text, 3),
    materials: matchVocab(MATERIAL_VOCAB, text, 3),
    construction: matchVocab(CONSTRUCTION_VOCAB, text, 6),
    aesthetics: matchVocab(AESTHETIC_VOCAB, text, 3),
    formality: matchVocab(FORMALITY_VOCAB, text, 2),
    resale: p.commerceType === 'resale' || RESALE_TEXT.test(text),
    price: amount !== null ? { amount, currency } : null,
    destination: classifyDestination(url),
  };
}

// ── Scoring ─────────────────────────────────────────────────────────────────

type DimensionVerdict = 'agree' | 'conflict' | 'unknown' | 'compatible';

const SILHOUETTE_CONFLICTS: Readonly<Record<string, readonly string[]>> = {
  oversized: ['slim', 'fitted'],
  relaxed: ['slim', 'fitted'],
  boxy: ['slim', 'fitted'],
  fitted: ['oversized', 'relaxed', 'boxy'],
  slim: ['oversized', 'relaxed', 'boxy', 'flared'],
  flared: ['slim', 'tapered'],
  tapered: ['flared'],
};
const PROPORTION_CONFLICTS: Readonly<Record<string, readonly string[]>> = {
  cropped: ['longline', 'maxi', 'ankle_length'],
  longline: ['cropped'],
  mini: ['midi', 'maxi', 'ankle_length', 'knee_length'],
  midi: ['mini', 'maxi'],
  maxi: ['mini', 'midi', 'cropped', 'knee_length'],
  knee_length: ['mini', 'maxi'],
  wide_leg: [],
  high_rise: ['low_rise'],
  low_rise: ['high_rise'],
};

function setVerdict(wanted: string[], have: string[], conflicts?: Readonly<Record<string, readonly string[]>>): DimensionVerdict {
  if (wanted.length === 0 || have.length === 0) return 'unknown';
  if (wanted.some((v) => have.includes(v))) return 'agree';
  if (!conflicts) return 'conflict';
  return wanted.some((v) => (conflicts[v] ?? []).some((c) => have.includes(c))) ? 'conflict' : 'unknown';
}

function colorVerdict(wanted: string[], have: string[]): DimensionVerdict {
  if (wanted.length === 0 || have.length === 0) return 'unknown';
  if (have.includes('multicolor')) return 'unknown';
  // Display families that read as each other in listings.
  const near: Readonly<Record<string, readonly string[]>> = {
    brown: ['camel', 'beige'],
    camel: ['brown', 'beige'],
    beige: ['camel', 'cream'],
    cream: ['white', 'beige'],
    white: ['cream'],
    navy: ['blue'],
    blue: ['navy'],
    burgundy: ['red'],
    red: ['burgundy'],
  };
  if (wanted.some((c) => have.includes(c))) return 'agree';
  if (wanted.some((c) => (near[c] ?? []).some((n) => have.includes(n)))) return 'compatible';
  return 'conflict';
}

function garmentVerdict(scanType: string | null, scanCategory: string | null, profile: ProductProfile): DimensionVerdict {
  if (scanType && profile.garmentType === scanType) return 'agree';
  if (!profile.category || !scanCategory) return 'unknown';
  // Skirts normalize to 'dress' in the existing taxonomy; keep that reading.
  if (profile.category === scanCategory) return 'compatible';
  // Blazers are catalogued separately but are outerwear for a jacket search.
  if ((scanCategory === 'outerwear' && profile.category === 'blazer') || (scanCategory === 'blazer' && profile.category === 'outerwear')) {
    return 'compatible';
  }
  return 'conflict';
}

export type ScoringTarget = {
  category: string | null;
  garmentType: string | null;
  colors: string[];
  silhouettes: string[];
  proportions: string[];
  patterns: string[];
  surfaces: string[];
  materials: string[];
  construction: string[];
  aesthetics: string[];
  formality: string[];
  brand: string | null;
};

const BASE_WEIGHTS: Readonly<Record<Dimension, number>> = {
  garment_type: 30,
  color: 15,
  silhouette: 10,
  proportion: 10,
  pattern: 8,
  surface: 8,
  material: 6,
  construction: 6,
  aesthetic: 4,
  formality: 3,
  brand: 0,
};

export function targetFromAttributes(attrs: GarmentAttributesV2): ScoringTarget {
  const strong = (g: Parameters<typeof valuesOf>[1]) =>
    attrs.attributes.filter((a) => a.group === g && a.evidence !== 'tentative').map((a) => a.value);
  return {
    category: attrs.category,
    garmentType: attrs.garmentType,
    colors: valuesOf(attrs, 'color_dominant').map((c) => canonicalColorWord(c)).filter((c): c is string => !!c),
    silhouettes: strong('silhouette'),
    proportions: strong('proportion'),
    patterns: valuesOf(attrs, 'pattern'),
    surfaces: valuesOf(attrs, 'surface'),
    materials: valuesOf(attrs, 'material'),
    construction: valuesOf(attrs, 'construction'),
    aesthetics: valuesOf(attrs, 'aesthetic'),
    formality: valuesOf(attrs, 'formality'),
    brand: attrs.brand.established ? attrs.brand.brand : null,
  };
}

export type DimensionReport = { verdicts: Record<Dimension, DimensionVerdict>; score: number };

export function scoreProfile(
  target: ScoringTarget,
  profile: ProductProfile,
  listing: { title?: unknown; brand?: unknown },
  weights: Readonly<Record<Dimension, number>> = BASE_WEIGHTS,
): DimensionReport {
  const verdicts: Record<Dimension, DimensionVerdict> = {
    garment_type: garmentVerdict(target.garmentType, target.category, profile),
    color: colorVerdict(target.colors, profile.colors),
    silhouette: setVerdict(target.silhouettes, profile.silhouettes, SILHOUETTE_CONFLICTS),
    proportion: setVerdict(target.proportions, profile.proportions, PROPORTION_CONFLICTS),
    pattern: target.patterns.length && profile.patterns.length
      ? (target.patterns.some((p) => profile.patterns.includes(p)) ? 'agree' : 'conflict')
      : 'unknown',
    surface: setVerdict(target.surfaces, profile.surfaces, {}),
    material: setVerdict(target.materials, profile.materials, {}),
    construction: target.construction.length && profile.construction.length
      ? (target.construction.some((c) => profile.construction.includes(c)) ? 'agree' : 'unknown')
      : 'unknown',
    aesthetic: setVerdict(target.aesthetics, profile.aesthetics, {}),
    formality: setVerdict(target.formality, profile.formality, {}),
    brand: target.brand ? brandVerdict(listing, target.brand) : 'unknown',
  };
  let earned = 0;
  let possible = 0;
  for (const dim of Object.keys(weights) as Dimension[]) {
    const weight = weights[dim];
    if (weight <= 0) continue;
    const v = verdicts[dim];
    const applicable = dim === 'garment_type' || dim === 'color' ? true : v !== 'unknown';
    if (!applicable) continue;
    possible += weight;
    if (v === 'agree') earned += weight;
    else if (v === 'compatible') earned += weight * 0.5;
    else if (v === 'conflict') earned -= weight * 0.5;
  }
  const score = possible > 0 ? Math.max(0, Math.min(100, Math.round((earned / possible) * 100))) : 0;
  return { verdicts, score };
}

function brandVerdict(listing: { title?: unknown; brand?: unknown }, brand: string): DimensionVerdict {
  const v = listingBrandVerdict(listing, brand);
  return v === 'agrees' ? 'agree' : v === 'contradicts' ? 'conflict' : 'unknown';
}

// ── Match classes (Intelligence E) ──────────────────────────────────────────

function classify(report: DimensionReport, existingClass: string | null): MatchClassV2 {
  const v = report.verdicts;
  if (existingClass === 'unsupported' || v.garment_type === 'conflict') return 'unsupported';
  if (existingClass === 'verified_exact') return 'verified_exact';
  const agreeCount = (['silhouette', 'proportion', 'pattern', 'surface', 'material', 'construction'] as Dimension[])
    .filter((d) => v[d] === 'agree').length;
  const conflictCount = (['color', 'silhouette', 'proportion', 'pattern'] as Dimension[]).filter((d) => v[d] === 'conflict').length;
  if (existingClass === 'probable' && conflictCount === 0) return 'strong_visual_match';
  if (v.garment_type === 'agree' && v.color === 'agree' && agreeCount >= 2 && conflictCount === 0) return 'strong_visual_match';
  const typeOk = v.garment_type === 'agree' || v.garment_type === 'compatible';
  if (typeOk && (v.silhouette === 'agree' || v.proportion === 'agree') && v.silhouette !== 'conflict' && v.proportion !== 'conflict') {
    return 'same_silhouette';
  }
  if (typeOk && (v.color === 'agree' || v.surface === 'agree' || v.material === 'agree' || v.pattern === 'agree')) {
    return 'similar_color_or_texture';
  }
  if (typeOk && v.aesthetic === 'agree') return 'similar_aesthetic';
  if (typeOk) return 'category_alternative';
  return v.garment_type === 'unknown' ? 'category_alternative' : 'unsupported';
}

const CLASS_RANK: Readonly<Record<MatchClassV2, number>> = {
  verified_exact: 6,
  strong_visual_match: 5,
  same_silhouette: 4,
  similar_color_or_texture: 3,
  similar_aesthetic: 2,
  category_alternative: 1,
  unsupported: 0,
};

// ── Grouping (Intelligence G) ───────────────────────────────────────────────

const TRACKING_PARAMS = /^(utm_[a-z]+|gclid|fbclid|srsltid|ref|ref_|cid|mc_cid|mc_eid|_ga|igshid|tag)$/i;

/** Canonical listing URL: lowercase host, no fragment, no tracking params, no trailing slash. */
export function canonicalListingUrl(raw: unknown): string | null {
  const normalized = normalizeUrl(raw);
  if (!normalized) return null;
  try {
    const u = new URL(normalized);
    u.hash = '';
    const keep = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.test(k)).sort(([a], [b]) => a.localeCompare(b));
    u.search = '';
    for (const [k, v] of keep) u.searchParams.append(k, v);
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
  } catch {
    return null;
  }
}

function productKey(p: Record<string, unknown>): string | null {
  const title = str(p.title) || str(p.name);
  if (!title) return null;
  const base = title
    .toLowerCase()
    .replace(/\s[-|–]\s.*$/, '') // marketplace suffix "Title - Retailer"
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (base.split(' ').length < 2) return null;
  const brand = brandKey(p.brand);
  return `${brand || '-'}|${base}`;
}

function variantKey(key: string): string {
  const [brand, title] = key.split('|');
  let stripped = title.replace(SIZE_TOKENS, ' ');
  for (const [, re] of COLOR_WORDS) stripped = stripped.replace(new RegExp(re.source, 'gi'), ' ');
  return `${brand}|${stripped.replace(/\s+/g, ' ').trim()}`;
}

export function groupResults(products: unknown[]): ResultGroup[] {
  const groups: ResultGroup[] = [];
  const byUrl = new Map<string, number[]>();
  const byProduct = new Map<string, number[]>();
  const byVariant = new Map<string, number[]>();
  products.forEach((raw, index) => {
    const p = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const url = canonicalListingUrl(p.productUrl ?? p.product_url ?? p.url);
    if (url) byUrl.set(url, [...(byUrl.get(url) ?? []), index]);
    // A resale listing is one physical item: never grouped with others by title.
    if (p.commerceType === 'resale') return;
    const key = productKey(p);
    if (key) {
      byProduct.set(key, [...(byProduct.get(key) ?? []), index]);
      byVariant.set(variantKey(key), [...(byVariant.get(variantKey(key)) ?? []), index]);
    }
  });
  let n = 0;
  for (const [, idx] of byUrl) if (idx.length > 1) groups.push({ kind: 'same_listing', key: `L${++n}`, productIndexes: idx });
  for (const [, idx] of byProduct) {
    if (idx.length < 2) continue;
    const sources = new Set(idx.map((i) => str((products[i] as Record<string, unknown>)?.source).toLowerCase()));
    if (sources.size > 1) groups.push({ kind: 'same_product_multiple_merchants', key: `P${++n}`, productIndexes: idx });
  }
  for (const [, idx] of byVariant) {
    if (idx.length < 2) continue;
    const titles = new Set(idx.map((i) => productKey(products[i] as Record<string, unknown>)));
    if (titles.size > 1) groups.push({ kind: 'variant_family', key: `V${++n}`, productIndexes: idx });
  }
  return groups;
}

// ── Explanations + labels (Intelligence F) ──────────────────────────────────

export type ExplainOptions = {
  matchConfidence?: MatchConfidenceContext | null;
  /** Whether the customer's own scanned brand was established (for brand_alternative). */
  scannedBrand?: string | null;
};

export function explainProducts(
  products: unknown[],
  target: ScoringTarget,
  options: ExplainOptions = {},
): { explanations: MatchExplanation[]; groups: ResultGroup[] } {
  const list = products.slice(0, V2_LIMITS.maxExplainedProducts);
  let existing: Array<string | null> = list.map((p) => {
    const mc = p && typeof p === 'object' ? (p as Record<string, unknown>).matchConfidence : null;
    return mc && typeof mc === 'object' && typeof (mc as Record<string, unknown>).class === 'string'
      ? (mc as Record<string, unknown>).class as string
      : null;
  });
  if (options.matchConfidence && existing.some((c) => c === null)) {
    // Reuse the existing authority on copies; the products themselves are untouched.
    const annotated = annotateMatchConfidence(list.map((p) => ({ ...(p as Record<string, unknown>) })), options.matchConfidence);
    existing = annotated.map((p, i) => existing[i] ?? ((p as Record<string, unknown>).matchConfidence as { class?: string } | undefined)?.class ?? null);
  }
  const groups = groupResults(list);
  const groupOf = new Map<number, string>();
  for (const g of groups) for (const i of g.productIndexes) if (!groupOf.has(i)) groupOf.set(i, g.key);

  const rows = list.map((raw, index) => {
    const p = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const profile = profileProduct(p);
    const report = scoreProfile(target, profile, { title: p.title, brand: p.brand });
    const matchClass = classify(report, existing[index]);
    const dims = Object.keys(report.verdicts) as Dimension[];
    const explanation: MatchExplanation = {
      index,
      productId: typeof p.id === 'string' ? p.id.slice(0, 80) : null,
      matchClass,
      attributeScore: report.score,
      agreed: dims.filter((d) => report.verdicts[d] === 'agree'),
      conflicts: dims.filter((d) => report.verdicts[d] === 'conflict'),
      unknown: dims.filter((d) => report.verdicts[d] === 'unknown' && (d !== 'brand' || !!target.brand)),
      labels: [],
      price: { known: profile.price !== null && profile.price.currency !== null, currency: profile.price?.currency ?? null },
      availability: 'not_verified',
      destination: profile.destination,
      provenance: p.commerceType === 'resale' ? 'resale' : p.commerceType === 'retail' ? 'retail' : 'unspecified',
      groupKey: groupOf.get(index) ?? null,
    };
    return { explanation, profile, report };
  });

  assignLabels(rows, target, options.scannedBrand ?? target.brand);
  return { explanations: rows.map((r) => r.explanation), groups };
}

type Row = { explanation: MatchExplanation; profile: ProductProfile; report: DimensionReport };

function assignLabels(rows: Row[], target: ScoringTarget, scannedBrand: string | null): void {
  const eligible = rows.filter((r) => r.explanation.matchClass !== 'unsupported' && r.explanation.destination !== 'invalid');
  const relevant = (r: Row) => CLASS_RANK[r.explanation.matchClass] >= CLASS_RANK.similar_color_or_texture;
  const best = (pool: Row[]) =>
    [...pool].sort((a, b) =>
      CLASS_RANK[b.explanation.matchClass] - CLASS_RANK[a.explanation.matchClass] ||
      b.explanation.attributeScore - a.explanation.attributeScore ||
      a.explanation.index - b.explanation.index
    )[0];

  const closest = best(eligible.filter(relevant));
  if (closest) closest.explanation.labels.push('closest_match');

  const sameShape = best(eligible.filter((r) =>
    r !== closest && CLASS_RANK[r.explanation.matchClass] >= CLASS_RANK.same_silhouette &&
    (r.report.verdicts.silhouette === 'agree' || r.report.verdicts.proportion === 'agree')
  ));
  if (sameShape) sameShape.explanation.labels.push('same_silhouette');

  const sameAesthetic = best(eligible.filter((r) =>
    r !== closest && r.report.verdicts.aesthetic === 'agree' && r.report.verdicts.garment_type !== 'conflict'
  ));
  if (sameAesthetic) sameAesthetic.explanation.labels.push('same_aesthetic');

  const resale = best(eligible.filter((r) => r.profile.resale && r.explanation.provenance === 'resale' && relevant(r)));
  if (resale) resale.explanation.labels.push('pre_owned_alternative');

  if (scannedBrand) {
    // The listing itself names a different brand (declared field or a known
    // brand family in the title); an unbranded look-alike never qualifies.
    const other = best(eligible.filter((r) => relevant(r) && r.report.verdicts.brand === 'conflict'));
    if (other) other.explanation.labels.push('brand_alternative');
  }

  // Price labels need a comparison price in the same declared currency.
  const comparison = closest?.profile.price;
  if (closest && comparison && comparison.currency) {
    const cheaper = best(eligible.filter((r) =>
      r !== closest && relevant(r) && r.profile.price && r.profile.price.currency === comparison.currency &&
      r.profile.price.amount <= comparison.amount * 0.8
    ));
    if (cheaper) cheaper.explanation.labels.push('affordable_alternative');
  }
  const priced = eligible.filter((r) =>
    CLASS_RANK[r.explanation.matchClass] >= CLASS_RANK.same_silhouette && r.profile.price?.currency
  );
  const currencies = new Set(priced.map((r) => r.profile.price!.currency));
  if (priced.length >= 2 && currencies.size === 1) {
    const value = [...priced].sort((a, b) =>
      a.profile.price!.amount - b.profile.price!.amount || a.explanation.index - b.explanation.index
    )[0];
    value.explanation.labels.push('best_value');
  }
}

// ── Refinement ranking ──────────────────────────────────────────────────────

export type RefinementRankingSummary = {
  inputCount: number;
  returnedCount: number;
  removedDuplicateListings: number;
  excluded: Record<'required_attribute_conflict' | 'excluded_attribute' | 'brand_requirement' | 'over_budget' | 'unsupported_category', number>;
  unverifiedConstraintCount: number;
  priceUnknownCount: number;
};

function weightsForPlan(plan: RefinementPlan): Record<Dimension, number> {
  const w: Record<Dimension, number> = { ...BASE_WEIGHTS };
  for (const g of plan.relaxed) if (g in w) w[g as Dimension] = 0;
  // A changed dimension is scored against the NEW value, with more weight.
  for (const g of plan.changed) if (g in w) w[g as Dimension] = Math.max(w[g as Dimension], 15);
  if (plan.formalityShift) w.formality = 10;
  if (plan.brandRequirement?.mode === 'same') w.brand = 10;
  return w;
}

function targetForPlan(plan: RefinementPlan): ScoringTarget {
  const base = targetFromAttributes(plan.baseAttributes);
  const values = (group: ConstraintGroup) =>
    [...plan.intent.requiredAttributes, ...plan.intent.preferredAttributes].filter((c) => c.group === group).map((c) => c.value);
  return {
    ...base,
    colors: values('color'),
    silhouettes: values('silhouette'),
    proportions: values('proportion'),
    patterns: values('pattern'),
    surfaces: plan.changed.includes('surface') ? [] : values('surface'),
    materials: values('material'),
    formality: plan.formalityShift ? values('formality') : base.formality,
    brand: plan.brandRequirement?.mode === 'same' ? plan.brandRequirement.brand : null,
  };
}

function constraintVerdict(c: Constraint, profile: ProductProfile, report: DimensionReport, listing: Record<string, unknown>): DimensionVerdict {
  switch (c.group) {
    case 'category':
      if (!profile.category) return 'unknown';
      if (profile.category === c.value) return 'agree';
      if ((c.value === 'outerwear' && profile.category === 'blazer') || (c.value === 'blazer' && profile.category === 'outerwear')) return 'unknown';
      return 'conflict';
    case 'garment_type':
      return profile.garmentType === c.value ? 'agree' : report.verdicts.garment_type === 'conflict' ? 'conflict' : 'unknown';
    case 'color':
      return colorVerdict([c.value], profile.colors) === 'compatible' ? 'unknown' : colorVerdict([c.value], profile.colors);
    case 'silhouette':
      return setVerdict([c.value], profile.silhouettes, SILHOUETTE_CONFLICTS);
    case 'proportion':
      return setVerdict([c.value], profile.proportions, PROPORTION_CONFLICTS);
    case 'material':
      // Material is never "conflicted" by a listing that merely names another
      // fabric alongside (blends); only an agreement counts.
      return profile.materials.includes(c.value) || profile.surfaces.some((s) => s.startsWith(c.value)) ? 'agree' : 'unknown';
    case 'pattern':
      return profile.patterns.length === 0 ? 'unknown' : profile.patterns.includes(c.value) ? 'agree' : 'conflict';
    case 'surface':
      return profile.surfaces.includes(c.value) ? 'agree' : 'unknown';
    case 'formality':
      return profile.formality.includes(c.value) ? 'agree' : 'unknown';
    case 'brand': {
      const v = listingBrandVerdict({ title: listing.title, brand: listing.brand }, c.value);
      return v === 'agrees' ? 'agree' : v === 'contradicts' ? 'conflict' : 'unknown';
    }
  }
}

function excludedHit(c: Constraint, profile: ProductProfile, listing: Record<string, unknown>): boolean {
  switch (c.group) {
    case 'color':
      // Only when the excluded color is the listing's ONLY stated color.
      return profile.colors.length > 0 && profile.colors.every((x) => x === c.value);
    case 'pattern':
      return profile.patterns.includes(c.value);
    case 'material':
      return profile.materials.includes(c.value);
    case 'surface':
      return profile.surfaces.includes(c.value);
    case 'brand':
      return listingBrandVerdict({ title: listing.title, brand: listing.brand }, c.value) === 'agrees';
    default:
      return false;
  }
}

/**
 * Re-order (and only where the customer's explicit constraints are
 * contradicted by the listing itself, remove) the offers the existing pipeline
 * returned for a refinement. Never adds an offer, never edits an offer field.
 */
export function rankRefinedProducts<T>(
  products: T[],
  plan: RefinementPlan,
): { products: T[]; summary: RefinementRankingSummary; explanations: MatchExplanation[]; groups: ResultGroup[] } {
  const target = targetForPlan(plan);
  const weights = weightsForPlan(plan);
  const summary: RefinementRankingSummary = {
    inputCount: products.length,
    returnedCount: 0,
    removedDuplicateListings: 0,
    excluded: { required_attribute_conflict: 0, excluded_attribute: 0, brand_requirement: 0, over_budget: 0, unsupported_category: 0 },
    unverifiedConstraintCount: 0,
    priceUnknownCount: 0,
  };
  const seenUrls = new Set<string>();
  const kept: Array<{ product: T; index: number; tier: number; score: number; price: number | null; resale: boolean }> = [];
  products.forEach((product, index) => {
    const listing = product && typeof product === 'object' ? product as unknown as Record<string, unknown> : {};
    const url = canonicalListingUrl(listing.productUrl ?? listing.product_url ?? listing.url);
    if (url) {
      if (seenUrls.has(url)) {
        summary.removedDuplicateListings += 1;
        return;
      }
      seenUrls.add(url);
    }
    const profile = profileProduct(listing);
    const report = scoreProfile(target, profile, { title: listing.title, brand: listing.brand }, weights);
    if (report.verdicts.garment_type === 'conflict') {
      summary.excluded.unsupported_category += 1;
      return;
    }
    let unverified = 0;
    for (const c of plan.intent.requiredAttributes) {
      const v = constraintVerdict(c, profile, report, listing);
      if (v === 'conflict') {
        summary.excluded[c.group === 'brand' ? 'brand_requirement' : 'required_attribute_conflict'] += 1;
        return;
      }
      if (v !== 'agree') unverified += 1;
    }
    for (const c of plan.intent.excludedAttributes) {
      if (excludedHit(c, profile, listing)) {
        summary.excluded[c.group === 'brand' ? 'brand_requirement' : 'excluded_attribute'] += 1;
        return;
      }
    }
    let priceTier = 0;
    if (plan.budget) {
      const price = profile.price;
      if (price && price.currency === plan.budget.currency) {
        if (price.amount > plan.budget.maxAmount) {
          summary.excluded.over_budget += 1;
          return;
        }
      } else {
        // Unknown price or undeclared/other currency: cannot be shown to be
        // within budget, so it ranks after every verified-in-budget offer.
        priceTier = 1;
        summary.priceUnknownCount += 1;
      }
    }
    if (unverified > 0) summary.unverifiedConstraintCount += 1;
    kept.push({
      product,
      index,
      tier: priceTier * 2 + (unverified > 0 ? 1 : 0),
      score: report.score,
      price: profile.price && profile.price.currency ? profile.price.amount : null,
      resale: profile.resale,
    });
  });

  const lower = plan.priceDirection === 'lower';
  const currencies = new Set(kept.filter((k) => k.price !== null).map((k) => normalizeCurrencyCode(
    (k.product as unknown as Record<string, unknown>).currency,
  )));
  const comparablePrices = lower && currencies.size === 1;
  kept.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (plan.sourcePreference === 'resale' && a.resale !== b.resale) return a.resale ? -1 : 1;
    if (comparablePrices) {
      // Among relevant offers, cheaper first; offers without a comparable price after.
      const aRel = a.score >= 50, bRel = b.score >= 50;
      if (aRel !== bRel) return aRel ? -1 : 1;
      if (a.price !== null && b.price !== null && a.price !== b.price) return a.price - b.price;
      if ((a.price === null) !== (b.price === null)) return a.price === null ? 1 : -1;
    }
    if (a.score !== b.score) return b.score - a.score;
    return a.index - b.index;
  });
  const ordered = kept.map((k) => k.product);
  summary.returnedCount = ordered.length;
  const explained = explainProducts(ordered as unknown[], target, { scannedBrand: target.brand });
  return { products: ordered, summary, explanations: explained.explanations, groups: explained.groups };
}
