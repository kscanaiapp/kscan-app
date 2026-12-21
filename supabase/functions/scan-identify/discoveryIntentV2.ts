/**
 * Scanner Contextual Intelligence V2 — discovery intent and refinement.
 *
 * Intelligence D (hard vs soft constraints), L/M (scan once, refine), N (closed
 * refinement vocabulary).
 *
 * Authority split:
 *   - The customer chooses WHAT changes, from a closed vocabulary (structured
 *     `changes`, or a short phrase parsed DETERMINISTICALLY here — no model call
 *     and no tool execution path).
 *   - The server decides everything else: which scan context is valid (signed
 *     token), which attributes exist, which constraints are hard, the search
 *     query, the provider limits, and product eligibility.
 *
 * Default preservation rule: every attribute the scan established is kept as a
 * SOFT preference unless the customer changed, relaxed or excluded it. Garment
 * category and type stay HARD so a refinement can never drift into another
 * kind of item. Changed values become hard requirements; the original value of
 * a changed dimension stops contributing to ranking entirely.
 */
import { normalizeCurrencyCode } from './offerCurrency.ts';
import {
  canonicalColorWord,
  classifyBrandObservation,
  COLOR_WORDS,
  extractGarmentAttributesV2,
  firstVocab,
  type GarmentAttributesV2,
  MATERIAL_VOCAB,
  PATTERN_VOCAB,
  PROPORTION_VOCAB,
  sanitizeFreeText,
  SILHOUETTE_VOCAB,
  SURFACE_VOCAB,
  valuesOf,
  vocabularyValues,
} from './fashionAttributesV2.ts';
import { V2_LIMITS } from './contextualIntelligenceV2Config.ts';

export type ConstraintGroup =
  | 'category'
  | 'garment_type'
  | 'color'
  | 'silhouette'
  | 'proportion'
  | 'material'
  | 'surface'
  | 'pattern'
  | 'formality'
  | 'brand';

export type Constraint = { group: ConstraintGroup; value: string };

export type DiscoveryIntentV2 = {
  requiredAttributes: Constraint[];
  preferredAttributes: Constraint[];
  excludedAttributes: Constraint[];
};

export const REFINEMENT_ACTIONS = Object.freeze([
  'change_color',
  'keep_color',
  'same_silhouette',
  'change_silhouette',
  'change_length',
  'change_material',
  'max_price',
  'lower_price',
  'pre_owned',
  'same_brand',
  'different_brand',
  'more_formal',
  'more_casual',
  'exclude',
  'relax',
] as const);

export type RefinementActionName = typeof REFINEMENT_ACTIONS[number];

export type RefinementAction = {
  action: RefinementActionName;
  value?: string;
  group?: ConstraintGroup;
  amount?: number;
  currency?: string;
};

export type RefinementRejection =
  | 'invalid_shape'
  | 'unknown_field'
  | 'too_many_changes'
  | 'unsupported_action'
  | 'unsupported_value'
  | 'duplicate_action'
  | 'contradictory_changes'
  | 'brand_not_established'
  | 'missing_recognition_context'
  | 'no_changes';

export type ClarificationReason = 'unrecognized_request' | 'currency_required' | 'ambiguous_length';

export type RefinementPlan = {
  actions: RefinementAction[];
  intent: DiscoveryIntentV2;
  preserved: ConstraintGroup[];
  changed: ConstraintGroup[];
  relaxed: ConstraintGroup[];
  budget: { maxAmount: number; currency: string } | null;
  priceDirection: 'lower' | null;
  sourcePreference: 'resale' | null;
  brandRequirement: { mode: 'same' | 'different'; brand: string } | null;
  formalityShift: 'more_formal' | 'more_casual' | null;
  refinedIdentification: Record<string, unknown>;
  refinedQuery: string;
  baseAttributes: GarmentAttributesV2;
};

export const COLOR_VALUES = vocabularyValues(COLOR_WORDS);
export const SILHOUETTE_VALUES = vocabularyValues(SILHOUETTE_VOCAB);
export const LENGTH_VALUES = Object.freeze(['cropped', 'longline', 'mini', 'midi', 'maxi', 'knee_length', 'ankle_length', 'hip_length']);
export const MATERIAL_VALUES = vocabularyValues(MATERIAL_VOCAB);
const EXCLUDABLE: Readonly<Record<string, readonly string[]>> = {
  color: COLOR_VALUES,
  pattern: vocabularyValues(PATTERN_VOCAB),
  material: MATERIAL_VALUES,
  surface: vocabularyValues(SURFACE_VOCAB),
};
const RELAXABLE: readonly ConstraintGroup[] = ['color', 'silhouette', 'proportion', 'material', 'surface', 'pattern'];

const human = (value: string) => value.replace(/_/g, ' ');

function str(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

// ── Initial discovery intent (no refinement) ───────────────────────────────

export function buildInitialDiscoveryIntent(attrs: GarmentAttributesV2): DiscoveryIntentV2 {
  const required: Constraint[] = [];
  const preferred: Constraint[] = [];
  if (attrs.category) required.push({ group: 'category', value: attrs.category });
  const strong = (e: string) => e === 'observed' || e === 'supported_inference' || e === 'customer_provided';
  for (const a of attrs.attributes) {
    if (a.group === 'garment_type' && strong(a.evidence)) required.push({ group: 'garment_type', value: a.value });
    else if (a.group === 'color_dominant' && strong(a.evidence)) {
      const fam = canonicalColorWord(a.value);
      if (fam) preferred.push({ group: 'color', value: fam });
    } else if (a.group === 'silhouette' || a.group === 'proportion' || a.group === 'pattern' || a.group === 'surface') {
      if (strong(a.evidence)) preferred.push({ group: a.group, value: a.value });
    }
  }
  if (attrs.brand.established && attrs.brand.brand) preferred.push({ group: 'brand', value: attrs.brand.brand });
  return { requiredAttributes: required, preferredAttributes: dedupe(preferred), excludedAttributes: [] };
}

function dedupe(list: Constraint[]): Constraint[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const key = `${c.group}:${c.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Request validation ─────────────────────────────────────────────────────

const ALLOWED_REQUEST_KEYS = new Set(['contextToken', 'changes', 'text']);
const ALLOWED_CHANGE_KEYS = new Set(['action', 'value', 'group', 'amount', 'currency']);

export type ParsedRefinementRequest =
  | { ok: true; contextToken: string; actions: RefinementAction[]; clarification: null }
  | { ok: true; contextToken: string; actions: RefinementAction[]; clarification: ClarificationReason }
  | { ok: false; reason: RefinementRejection };

/** Structural validation of `body.refinement` before any token or provider work. */
export function parseRefinementRequest(
  raw: unknown,
  context: { category?: string | null } = {},
): ParsedRefinementRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'invalid_shape' };
  const src = raw as Record<string, unknown>;
  for (const key of Object.keys(src)) if (!ALLOWED_REQUEST_KEYS.has(key)) return { ok: false, reason: 'unknown_field' };
  if (typeof src.contextToken !== 'string' || !src.contextToken) return { ok: false, reason: 'invalid_shape' };
  const actions: RefinementAction[] = [];
  if (src.changes !== undefined) {
    if (!Array.isArray(src.changes)) return { ok: false, reason: 'invalid_shape' };
    if (src.changes.length > V2_LIMITS.maxRefinementChanges) return { ok: false, reason: 'too_many_changes' };
    for (const entry of src.changes) {
      const parsed = parseChange(entry);
      if (!parsed.ok) return parsed;
      actions.push(parsed.action);
    }
  }
  let clarification: ClarificationReason | null = null;
  if (src.text !== undefined) {
    if (typeof src.text !== 'string' || src.text.length > V2_LIMITS.maxRefinementTextLength) {
      return { ok: false, reason: 'invalid_shape' };
    }
    const fromText = parseRefinementText(src.text, context.category ?? null);
    if (fromText.clarification) clarification = fromText.clarification;
    actions.push(...fromText.actions);
  }
  if (actions.length > V2_LIMITS.maxRefinementChanges) return { ok: false, reason: 'too_many_changes' };
  if (actions.length === 0) {
    if (src.text !== undefined) {
      return { ok: true, contextToken: src.contextToken, actions, clarification: clarification ?? 'unrecognized_request' };
    }
    return { ok: false, reason: 'no_changes' };
  }
  const conflict = findContradiction(actions);
  if (conflict) return { ok: false, reason: conflict };
  return clarification
    ? { ok: true, contextToken: src.contextToken, actions, clarification }
    : { ok: true, contextToken: src.contextToken, actions, clarification: null };
}

function parseChange(entry: unknown): { ok: true; action: RefinementAction } | { ok: false; reason: RefinementRejection } {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, reason: 'invalid_shape' };
  const src = entry as Record<string, unknown>;
  for (const key of Object.keys(src)) if (!ALLOWED_CHANGE_KEYS.has(key)) return { ok: false, reason: 'unknown_field' };
  const action = src.action;
  if (typeof action !== 'string' || !(REFINEMENT_ACTIONS as readonly string[]).includes(action)) {
    return { ok: false, reason: 'unsupported_action' };
  }
  const name = action as RefinementActionName;
  const value = typeof src.value === 'string' ? src.value.trim().toLowerCase().replace(/[\s-]+/g, '_') : undefined;
  const inSet = (set: readonly string[]) => value !== undefined && set.includes(value);
  switch (name) {
    case 'change_color':
      return inSet(COLOR_VALUES) ? { ok: true, action: { action: name, value } } : { ok: false, reason: 'unsupported_value' };
    case 'change_silhouette':
      return inSet(SILHOUETTE_VALUES) ? { ok: true, action: { action: name, value } } : { ok: false, reason: 'unsupported_value' };
    case 'change_length':
      return inSet(LENGTH_VALUES) ? { ok: true, action: { action: name, value } } : { ok: false, reason: 'unsupported_value' };
    case 'change_material':
      return inSet(MATERIAL_VALUES) ? { ok: true, action: { action: name, value } } : { ok: false, reason: 'unsupported_value' };
    case 'max_price': {
      const amount = src.amount;
      const currency = normalizeCurrencyCode(src.currency);
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > 100_000 || !currency) {
        return { ok: false, reason: 'unsupported_value' };
      }
      return { ok: true, action: { action: name, amount: Math.round(amount * 100) / 100, currency } };
    }
    case 'exclude': {
      const group = src.group;
      if (typeof group !== 'string' || !EXCLUDABLE[group] || !inSet(EXCLUDABLE[group])) return { ok: false, reason: 'unsupported_value' };
      return { ok: true, action: { action: name, group: group as ConstraintGroup, value } };
    }
    case 'relax': {
      const group = src.group;
      if (typeof group !== 'string' || !(RELAXABLE as readonly string[]).includes(group)) return { ok: false, reason: 'unsupported_value' };
      return { ok: true, action: { action: name, group: group as ConstraintGroup } };
    }
    default:
      if (src.value !== undefined || src.amount !== undefined || src.group !== undefined) {
        return { ok: false, reason: 'unsupported_value' };
      }
      return { ok: true, action: { action: name } };
  }
}

function findContradiction(actions: RefinementAction[]): RefinementRejection | null {
  const names = actions.map((a) => a.action);
  const keyed = actions.map((a) => `${a.action}:${a.group ?? ''}`);
  if (new Set(keyed).size !== keyed.length) return 'duplicate_action';
  const has = (n: RefinementActionName) => names.includes(n);
  const pairs: Array<[RefinementActionName, RefinementActionName]> = [
    ['change_color', 'keep_color'],
    ['same_brand', 'different_brand'],
    ['same_silhouette', 'change_silhouette'],
    ['more_formal', 'more_casual'],
    ['max_price', 'lower_price'],
  ];
  for (const [a, b] of pairs) if (has(a) && has(b)) return 'contradictory_changes';
  const changedColor = actions.find((a) => a.action === 'change_color')?.value;
  if (changedColor && actions.some((a) => a.action === 'exclude' && a.group === 'color' && a.value === changedColor)) {
    return 'contradictory_changes';
  }
  if (actions.some((a) => a.action === 'keep_color') && actions.some((a) => a.action === 'relax' && a.group === 'color')) {
    return 'contradictory_changes';
  }
  if (actions.some((a) => a.action === 'change_material') && actions.some((a) => a.action === 'relax' && a.group === 'material')) {
    return 'contradictory_changes';
  }
  return null;
}

// ── Deterministic phrase parser (no model call) ────────────────────────────

const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = { '$': 'USD', '€': 'EUR', '£': 'GBP' };

export function parseRefinementText(
  text: string,
  category: string | null,
): { actions: RefinementAction[]; clarification: ClarificationReason | null } {
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}$€£.\s'-]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const actions: RefinementAction[] = [];
  let clarification: ClarificationReason | null = null;
  const add = (a: RefinementAction) => {
    if (!actions.some((x) => x.action === a.action && x.group === a.group)) actions.push(a);
  };

  // Price.
  const priceMatch = /\b(?:under|below|less than|max(?:imum)?|up to|no more than)\s*([$€£])?\s*(\d{1,6}(?:\.\d{1,2})?)\s*(usd|eur|gbp|dollars?|euros?|pounds?)?/.exec(t);
  if (priceMatch) {
    const amount = Number(priceMatch[2]);
    const word = priceMatch[3] ?? '';
    const currency = priceMatch[1]
      ? CURRENCY_SYMBOLS[priceMatch[1]]
      : /usd|dollar/.test(word) ? 'USD' : /eur|euro/.test(word) ? 'EUR' : /gbp|pound/.test(word) ? 'GBP' : null;
    if (currency && amount > 0) add({ action: 'max_price', amount, currency });
    else clarification = 'currency_required';
  } else if (/\b(cheaper|less expensive|lower[- ]priced?|more affordable|affordable|budget|inexpensive)\b/.test(t)) {
    add({ action: 'lower_price' });
  }

  if (/\b(pre-?owned|second-?hand|used|resale|thrift(?:ed)?|consignment)\b/.test(t)) add({ action: 'pre_owned' });
  if (/\b(another|different|other) brands?\b|\bnot (?:this|the same) brand\b/.test(t)) add({ action: 'different_brand' });
  else if (/\bsame brand\b/.test(t)) add({ action: 'same_brand' });
  if (/\b(more formal|dressier|dressy|smarter|more polished|for work|office)\b/.test(t)) add({ action: 'more_formal' });
  else if (/\b(more casual|less formal|everyday|laid-?back)\b/.test(t)) add({ action: 'more_casual' });

  const keepShape = /\b(same|keep(?: the)?|similar) (shape|silhouette|cut|fit|style)\b/.test(t);
  if (keepShape) add({ action: 'same_silhouette' });
  const keepColor = /\b(same|keep(?: the)?) colou?r\b/.test(t);
  if (keepColor) add({ action: 'keep_color' });

  // Exclusions: "not black", "no stripes", "without leather".
  for (const m of t.matchAll(/\b(?:not|no|without|except)\s+([a-z-]+(?:\s[a-z-]+)?)/g)) {
    const phrase = m[1];
    const color = firstVocab(COLOR_WORDS, phrase);
    if (color && !/\bbrand\b/.test(phrase)) {
      add({ action: 'exclude', group: 'color', value: color });
      continue;
    }
    const pattern = firstVocab(PATTERN_VOCAB, phrase);
    if (pattern) add({ action: 'exclude', group: 'pattern', value: pattern });
    const material = firstVocab(MATERIAL_VOCAB, phrase);
    if (material) add({ action: 'exclude', group: 'material', value: material });
  }
  const excludedColors = new Set(actions.filter((a) => a.action === 'exclude' && a.group === 'color').map((a) => a.value));

  // Color change: a color word that is not excluded and not part of "same color".
  if (!keepColor) {
    const stripped = t.replace(/\b(?:not|no|without|except)\s+[a-z-]+(?:\s[a-z-]+)?/g, ' ');
    const color = firstVocab(COLOR_WORDS, stripped);
    if (color && !excludedColors.has(color)) add({ action: 'change_color', value: color });
  }

  // Material change: "in leather", "a wool version", "made of linen".
  const materialPhrase = /\b(?:in|made of|made from|a|an)\s+((?:faux |vegan )?[a-z]+)(?:\s+(?:version|one|instead|option))?\b/g;
  for (const m of t.matchAll(materialPhrase)) {
    const material = firstVocab(MATERIAL_VOCAB, m[1]);
    if (material && !actions.some((a) => a.action === 'exclude' && a.value === material)) {
      add({ action: 'change_material', value: material });
      break;
    }
  }

  // Length.
  const explicitLength = firstVocab(PROPORTION_VOCAB, t);
  if (explicitLength && (LENGTH_VALUES as readonly string[]).includes(explicitLength)) {
    add({ action: 'change_length', value: explicitLength });
  } else if (/\b(shorter|short version)\b/.test(t) || /\b(longer|long version)\b/.test(t)) {
    const shorter = /\bshorter|short version\b/.test(t);
    const value = category === 'outerwear' || category === 'blazer' || category === 'top'
      ? (shorter ? 'cropped' : 'longline')
      : category === 'dress'
      ? (shorter ? 'mini' : 'maxi')
      : null;
    if (value) add({ action: 'change_length', value });
    else clarification = clarification ?? 'ambiguous_length';
  }

  // Silhouette change: "oversized", "more fitted" (only when not "same shape").
  if (!keepShape) {
    const sil = firstVocab(SILHOUETTE_VOCAB, t);
    if (sil) add({ action: 'change_silhouette', value: sil });
  }

  return { actions: actions.slice(0, V2_LIMITS.maxRefinementChanges + 1), clarification };
}

// ── Context reconstruction and plan ────────────────────────────────────────

const CONTEXT_STRING_KEYS = [
  'item_type', 'subtype', 'primary_color', 'pattern', 'material_estimate', 'silhouette', 'fit', 'length',
  'sleeve_length', 'neckline_or_lapel', 'closure', 'scan_quality_note',
] as const;
const CONTEXT_ARRAY_KEYS: ReadonlyArray<readonly [string, number]> = [
  ['secondary_colors', 3],
  ['distinctive_features', 6],
  ['style_tags', 6],
  ['occasion_tags', 4],
];

/**
 * The bounded identification subset a context token carries. Brand fields are
 * kept ONLY when the brand was established from evidence, so an unverified
 * guess can never be "preserved" into a later search. No search queries, no
 * URLs, no image data, no user data.
 */
export function toContextIdentification(raw: unknown): Record<string, unknown> {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const out: Record<string, unknown> = {};
  for (const key of CONTEXT_STRING_KEYS) {
    const v = sanitizeFreeText(src[key], 60);
    if (v) out[key] = v;
  }
  for (const [key, max] of CONTEXT_ARRAY_KEYS) {
    if (!Array.isArray(src[key])) continue;
    const list = (src[key] as unknown[]).map((v) => sanitizeFreeText(v, 60)).filter((v): v is string => !!v).slice(0, max);
    if (list.length) out[key] = list;
  }
  if (typeof src.confidence_score === 'number' && Number.isFinite(src.confidence_score)) {
    out.confidence_score = Math.max(0, Math.min(1, src.confidence_score));
  }
  const brand = classifyBrandObservation(src);
  if (brand.established && brand.brand) {
    if (brand.status === 'visible_wordmark') out.visible_brand_text = brand.brand;
    else {
      out.logo_detected = true;
      out.logo_brand = brand.brand;
      out.logo_confidence = 'high';
    }
  }
  return out;
}

export function buildRefinementPlan(
  contextIdentification: Record<string, unknown>,
  mode: 'image' | 'text',
  actions: RefinementAction[],
): { ok: true; plan: RefinementPlan } | { ok: false; reason: RefinementRejection } {
  const base = extractGarmentAttributesV2(contextIdentification, { inputMode: mode });
  if (!base.category) return { ok: false, reason: 'missing_recognition_context' };
  const has = (n: RefinementActionName) => actions.some((a) => a.action === n);
  const get = (n: RefinementActionName) => actions.find((a) => a.action === n);

  if ((has('same_brand') || has('different_brand')) && !(base.brand.established && base.brand.brand)) {
    return { ok: false, reason: 'brand_not_established' };
  }

  const required: Constraint[] = [{ group: 'category', value: base.category }];
  const preferred: Constraint[] = [];
  const excluded: Constraint[] = [];
  const changed = new Set<ConstraintGroup>();
  const relaxed = new Set<ConstraintGroup>();
  for (const a of actions) if (a.action === 'relax' && a.group) relaxed.add(a.group);

  // Garment type stays hard unless the silhouette itself is being changed.
  const garmentType = base.garmentType;
  if (garmentType) required.push({ group: 'garment_type', value: garmentType });

  // Color.
  const baseColor = valuesOf(base, 'color_dominant').map((c) => canonicalColorWord(c)).find(Boolean) ?? null;
  const colorChange = get('change_color')?.value ?? null;
  if (colorChange) {
    changed.add('color');
    required.push({ group: 'color', value: colorChange });
  } else if (has('keep_color') && baseColor) {
    required.push({ group: 'color', value: baseColor });
  } else if (baseColor && !relaxed.has('color')) {
    preferred.push({ group: 'color', value: baseColor });
  }

  // Silhouette / proportion.
  const baseSilhouettes = valuesOf(base, 'silhouette');
  const baseProportions = valuesOf(base, 'proportion');
  const silhouetteChange = get('change_silhouette')?.value ?? null;
  const lengthChange = get('change_length')?.value ?? null;
  if (silhouetteChange) {
    changed.add('silhouette');
    required.push({ group: 'silhouette', value: silhouetteChange });
  } else if (!relaxed.has('silhouette')) {
    for (const s of baseSilhouettes) (has('same_silhouette') ? required : preferred).push({ group: 'silhouette', value: s });
  }
  if (lengthChange) {
    changed.add('proportion');
    required.push({ group: 'proportion', value: lengthChange });
  } else if (!relaxed.has('proportion')) {
    for (const p of baseProportions) (has('same_silhouette') ? required : preferred).push({ group: 'proportion', value: p });
  }

  // Material / surface / pattern: soft unless the customer asked.
  const materialChange = get('change_material')?.value ?? null;
  if (materialChange) {
    changed.add('material');
    changed.add('surface');
    required.push({ group: 'material', value: materialChange });
  } else {
    if (!relaxed.has('material')) for (const m of valuesOf(base, 'material')) preferred.push({ group: 'material', value: m });
    if (!relaxed.has('surface')) for (const s of valuesOf(base, 'surface')) preferred.push({ group: 'surface', value: s });
  }
  if (!relaxed.has('pattern')) for (const p of valuesOf(base, 'pattern')) preferred.push({ group: 'pattern', value: p });

  for (const a of actions) {
    if (a.action === 'exclude' && a.group && a.value) excluded.push({ group: a.group, value: a.value });
  }
  // An excluded value can never also be preferred.
  const isExcluded = (c: Constraint) => excluded.some((e) => e.group === c.group && e.value === c.value);

  // Formality shift.
  const formalityShift = has('more_formal') ? 'more_formal' : has('more_casual') ? 'more_casual' : null;
  if (formalityShift === 'more_formal') {
    preferred.push({ group: 'formality', value: 'business' }, { group: 'formality', value: 'evening' }, { group: 'formality', value: 'smart_casual' });
  } else if (formalityShift === 'more_casual') {
    preferred.push({ group: 'formality', value: 'casual' });
  }

  // Brand.
  let brandRequirement: RefinementPlan['brandRequirement'] = null;
  if (has('same_brand') && base.brand.brand) {
    brandRequirement = { mode: 'same', brand: base.brand.brand };
    required.push({ group: 'brand', value: base.brand.brand });
  } else if (has('different_brand') && base.brand.brand) {
    brandRequirement = { mode: 'different', brand: base.brand.brand };
    excluded.push({ group: 'brand', value: base.brand.brand });
  }

  const maxPrice = get('max_price');
  const budget = maxPrice && maxPrice.amount && maxPrice.currency ? { maxAmount: maxPrice.amount, currency: maxPrice.currency } : null;

  // Refined identification: only the requested dimensions change.
  const refined: Record<string, unknown> = { ...contextIdentification };
  delete refined.search_queries;
  if (colorChange) {
    refined.primary_color = human(colorChange);
    delete refined.secondary_colors;
  }
  if (relaxed.has('color')) {
    delete refined.primary_color;
    delete refined.secondary_colors;
  }
  if (materialChange) refined.material_estimate = human(materialChange);
  if (relaxed.has('material')) delete refined.material_estimate;
  if (relaxed.has('pattern')) delete refined.pattern;
  if (silhouetteChange) {
    refined.silhouette = human(silhouetteChange);
    delete refined.fit;
  }
  if (relaxed.has('silhouette')) {
    delete refined.silhouette;
    delete refined.fit;
  }
  if (lengthChange) refined.length = human(lengthChange);
  if (brandRequirement?.mode === 'different' || !brandRequirement) {
    // Brand is used for retrieval only when the customer asked for the same brand.
    delete refined.visible_brand_text;
    delete refined.logo_brand;
    delete refined.logo_confidence;
    refined.logo_detected = false;
  }
  delete refined.brand_guess;

  const preservedGroups = new Set<ConstraintGroup>();
  for (const c of [...required, ...preferred]) if (!changed.has(c.group)) preservedGroups.add(c.group);
  for (const r of relaxed) preservedGroups.delete(r);

  const plan: RefinementPlan = {
    actions,
    intent: {
      requiredAttributes: dedupe(required),
      preferredAttributes: dedupe(preferred.filter((c) => !isExcluded(c))),
      excludedAttributes: dedupe(excluded),
    },
    preserved: [...preservedGroups],
    changed: [...changed],
    relaxed: [...relaxed],
    budget,
    priceDirection: has('lower_price') ? 'lower' : null,
    sourcePreference: has('pre_owned') ? 'resale' : null,
    brandRequirement,
    formalityShift,
    refinedIdentification: refined,
    refinedQuery: buildRefinedQuery(refined, base, {
      colorChange,
      materialChange,
      lengthChange,
      silhouetteChange,
      sameSilhouette: has('same_silhouette'),
      sameBrand: brandRequirement?.mode === 'same' ? brandRequirement.brand : null,
      preOwned: has('pre_owned'),
      relaxed,
    }),
    baseAttributes: base,
  };
  return { ok: true, plan };
}

/**
 * Deterministic provider query for a refinement. The model's original
 * search_queries are dropped because they encode the ORIGINAL values ("brown
 * suede bomber"); reusing them would silently undo the customer's change.
 */
function buildRefinedQuery(
  refined: Record<string, unknown>,
  base: GarmentAttributesV2,
  opts: {
    colorChange: string | null;
    materialChange: string | null;
    lengthChange: string | null;
    silhouetteChange: string | null;
    sameSilhouette: boolean;
    sameBrand: string | null;
    preOwned: boolean;
    relaxed: Set<ConstraintGroup>;
  },
): string {
  const parts: string[] = [];
  if (opts.sameBrand) parts.push(opts.sameBrand);
  const color = opts.colorChange
    ? human(opts.colorChange)
    : opts.relaxed.has('color')
    ? ''
    : str(refined.primary_color);
  if (color) parts.push(color);
  const material = opts.materialChange ? human(opts.materialChange) : '';
  if (material) parts.push(material);
  const proportion = opts.lengthChange
    ? human(opts.lengthChange)
    : !opts.relaxed.has('proportion')
    ? (valuesOf(base, 'proportion')[0] ? human(valuesOf(base, 'proportion')[0]) : '')
    : '';
  if (proportion) parts.push(proportion);
  const silhouette = opts.silhouetteChange
    ? human(opts.silhouetteChange)
    : opts.sameSilhouette && valuesOf(base, 'silhouette')[0]
    ? human(valuesOf(base, 'silhouette')[0])
    : '';
  if (silhouette) parts.push(silhouette);
  const noun = base.garmentType ? human(base.garmentType) : str(refined.subtype) || str(refined.item_type) || base.category || '';
  if (noun) parts.push(noun);
  if (opts.preOwned) parts.push('pre-owned');
  const words: string[] = [];
  for (const word of parts.join(' ').split(/\s+/)) {
    if (word && !words.some((x) => x.toLowerCase() === word.toLowerCase())) words.push(word);
  }
  return words.join(' ').slice(0, 120);
}
