/**
 * Centralized VTO eligibility.
 *
 * Every "can this item be tried on" question in the app goes through here.
 * No UI component may re-derive it with its own `if (category === ...)`.
 *
 * THE SERVER IS AUTHORITATIVE. This module exists so the UI can hide an
 * affordance the user cannot use; supabase/functions/vto-generate re-derives
 * eligibility from the same rules and refuses anything it disagrees with.
 * __tests__/vtoEligibilityParity.test.js asserts the two canonicalizers agree
 * over a shared fixture table, so a divergence is a test failure rather than a
 * silent wasted round trip.
 *
 * The supported-category set is deliberately NOT frozen here: it defaults
 * conservatively and is narrowed/widened by remote config once benchmark
 * evidence exists (see docs/vto-foundation.md). Reliability beats breadth.
 */

import type { VtoEligibility, VtoGarmentSlot } from '../../types/vto';

/**
 * Canonical taxonomy tokens, mirroring normalizeCategory in
 * supabase/functions/_shared/scanHelpers.ts. Kept compact on purpose: the
 * client only needs the garment-bearing branches, and the parity test pins
 * the agreement.
 */
const CANONICAL_PATTERNS: ReadonlyArray<{ token: string; pattern: RegExp }> = [
  { token: 'blazer', pattern: /\b(blazers?|suit jackets?|tailored jackets?|sports? coats?|sport coats?)\b/ },
  {
    token: 'outerwear',
    pattern:
      /\b(jackets?|coats?|outerwear|parkas?|trench(?:\s?coats?)?|puffers?|puffer jackets?|down jackets?|bombers?|bomber jackets?|windbreakers?|overcoats?|peacoats?|pea coats?|anoraks?|raincoats?|rain jackets?)\b/,
  },
  { token: 'dress', pattern: /\b(dress(?:es)?|gowns?|sundress(?:es)?|frocks?)\b/ },
  { token: 'pants', pattern: /\b(jeans|pants|trousers|slacks|leggings|shorts|chinos|joggers|sweatpants|culottes)\b/ },
  {
    token: 'top',
    pattern: /\b(shirts?|blouses?|tops?|tanks?|tank tops?|tees?|t-shirts?|tshirts?|sweaters?|hoodies?|jumpers?|pullovers?|polos?|cardigans?)\b/,
  },
  { token: 'footwear', pattern: /\b(sneakers?|shoes?|boots?|heels?|loafers?|sandals?|pumps?|trainers?|flats?|oxfords|mules?|espadrilles?|footwear)\b/ },
  {
    token: 'bag',
    pattern: /\b(bags?|handbags?|purses?|totes?|clutch(?:es)?|backpacks?|satchels?|crossbody|cross-body|duffels?|duffles?)\b/,
  },
  {
    token: 'accessory',
    pattern:
      /\b(belts?|jewelry|jewellery|necklaces?|bracelets?|rings?|earrings?|sunglasses|scarf|scarves|hats?|caps?|beanies?|gloves?|watch(?:es)?|ties?|wallets?)\b/,
  },
];

/**
 * VTO-LOCAL SKIRT RECOGNITION (VTO2-D03). The shared Scanner/Commerce
 * normalizeCategory has no skirt rule, so "pleated skirt" falls through as the
 * raw string and VTO could never serve it as a lower garment. Changing the
 * shared taxonomy would move Scanner ranking and commerce routing, so the rule
 * lives here instead, applied ONLY when the shared taxonomy did not already
 * claim the string (a "skirt dress" stays a dress; a "blouse and skirt set"
 * stays a top). A suit is a two-piece and is never collapsed to its skirt.
 * The server (supabase/functions/vto-generate/vtoEligibility.ts) applies the identical rule;
 * the parity test pins the agreement.
 */
const VTO_SKIRT_PATTERN = /\b(skirts?|skorts?|miniskirts?|maxiskirts?)\b/;
const VTO_SKIRT_EXCLUSION = /\bsuits?\b/;

/**
 * Garment words that only describe another garment, as in normalizeCategory:
 * "low-top sneakers" are not a top and "dress shoes" are not a dress.
 */
const HIGH_OR_LOW_TOPS = /\b(hi(?:gh)?[\s-])?(?:low|mid|high)[\s-]tops?\b/g; // "high low top" is a hem, not a shoe
const DRESS_AS_STYLE = /\bdress(?=\s+(?:shoes?|boots?|sandals?|loafers?|heels?|sneakers?|shirts?|pants|trousers|slacks|shorts|socks?)\b)/g;
const TOP_HANDLE = /\btop[\s-]handles?\b/g;
const DRESS_CUT_AS_JACKET = /\b(?:blazer|coat|jacket)[\s-](?=dress(?:es)?\b)/g;

/** Canonicalize a free-form category the same way the backend taxonomy does. */
export function toCanonicalVtoCategory(input: string | null | undefined): string {
  if (!input || typeof input !== 'string') return '';
  const lower = input.toLowerCase().trim();
  if (lower === 'non_fashion' || lower === 'non-fashion') return 'NON_FASHION';
  const named = lower
    .replace(HIGH_OR_LOW_TOPS, (match, hem) => (hem ? match : 'sneakers'))
    .replace(DRESS_AS_STYLE, '')
    .replace(TOP_HANDLE, '')
    .replace(DRESS_CUT_AS_JACKET, '');
  for (const { token, pattern } of CANONICAL_PATTERNS) {
    if (pattern.test(named)) return token;
  }
  // VTO-local, applied only after the shared taxonomy declined the string.
  if (VTO_SKIRT_PATTERN.test(lower) && !VTO_SKIRT_EXCLUSION.test(lower)) return 'skirt';
  return lower;
}

/** Garment words that mean a one-piece, including compounds such as "shirtdress". */
const VTO_ONE_PIECE_PATTERN =
  /(?:dress|gown|frock)(?:es|s)?\b|\b(?:jumpsuits?|playsuits?|rompers?|catsuits?|unitards?|overalls|dungarees|kaftans?|caftans?|abayas?|cheongsams?|qipaos?|saris?|sarees?)\b/;

export interface VtoNamedGarment {
  subtype?: unknown;
  clothingType?: unknown;
  category?: unknown;
  title?: unknown;
}

/** What one label says the garment is: a dress, a skirt, something else, or nothing. */
function namedVtoRole(value: unknown): 'dress' | 'skirt' | 'other' | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const canonical = toCanonicalVtoCategory(value);
  if (canonical === 'dress' || canonical === 'skirt') return canonical;
  if (CANONICAL_PATTERNS.some(({ token }) => token === canonical)) return 'other';
  if (VTO_SKIRT_PATTERN.test(canonical) || /\bbottoms?\b/.test(canonical)) return 'other';
  return VTO_ONE_PIECE_PATTERN.test(canonical) ? 'dress' : null;
}

/**
 * The try-on category of a garment described by several labels (CX-14).
 *
 * Scanner and Closet file skirts under the broad group "dress". The group alone
 * therefore cannot say that a garment is worn as a full dress, and a skirt
 * generated as one is a wrong, billable result. When the labels together read as
 * a dress, the most specific label that names a garment decides instead.
 *
 * Returns '' (no try-on) when nothing names the garment, or when its name and
 * its group disagree. Every other category is returned exactly as before.
 * The server (supabase/functions/vto-generate/vtoEligibility.ts) applies the same rule.
 */
export function resolveNamedVtoCategory(garment: VtoNamedGarment): string {
  const joined = [garment.subtype, garment.clothingType, garment.category]
    .filter((v): v is string => typeof v === 'string' && !!v.trim()).join(' ');
  if (toCanonicalVtoCategory(joined) !== 'dress') return joined;

  const group = typeof garment.category === 'string' ? garment.category.toLowerCase().trim() : '';
  const groupRole = namedVtoRole(group);
  // The customer or the scanner filed it as something other than a dress.
  if (groupRole === 'other' || groupRole === 'skirt') return '';
  // "Maxi dress" names a garment; "dress" and "Skirts & Dresses" are only groups.
  const groupIsName = !/^(?:dress|dresses)$/.test(group) && !VTO_SKIRT_PATTERN.test(group);
  for (const label of [garment.subtype, garment.clothingType, groupIsName ? garment.category : null, garment.title]) {
    const role = namedVtoRole(label);
    if (role) return role === 'other' ? '' : role;
  }
  return '';
}

/** Which body region a canonical garment token occupies, or null if the token
 *  is not a wearable garment VTO can visualize (footwear, bags, accessories). */
const SLOT_BY_CANONICAL: Readonly<Record<string, VtoGarmentSlot>> = {
  top: 'top',
  outerwear: 'top',
  blazer: 'top',
  dress: 'full_body',
  jumpsuit: 'full_body',
  pants: 'bottom',
  skirt: 'bottom',
};

export function resolveVtoGarmentSlot(canonical: string): VtoGarmentSlot | null {
  return SLOT_BY_CANONICAL[canonical] ?? null;
}

/**
 * Conservative launch default. Deliberately narrower than the full slot map:
 * bottoms are recognised as garments but are not enabled until benchmark
 * evidence says they render acceptably. Remote config may narrow or widen it.
 */
export const DEFAULT_VTO_SUPPORTED_CATEGORIES: readonly string[] = [
  'top',
  'outerwear',
  'blazer',
  'dress',
];

export interface VtoEligibilityInput {
  /** Advisory readiness only. The server resolves the owned reference anew. */
  ownedMediaReady?: boolean;
  /**
   * Advisory readiness for a user-supplied (device-local) garment, which has no
   * remote URL to judge. It waives the URL rule and nothing else: category,
   * feature control and entitlement are evaluated exactly as for any item, and
   * the server re-validates the bytes it actually receives.
   */
  inlineMediaReady?: boolean;
  /** Free-form category as commerce produced it. */
  category: string | null | undefined;
  /** Remote https garment image. A garment with no image cannot be rendered. */
  imageUrl: string | null | undefined;
  /** Stable reference to the commerce candidate. */
  productRef: string | null | undefined;
  /** Server kill switch / client rollout flag, already resolved. */
  featureEnabled: boolean;
  /** Resolved K+ state. UX only on the client; enforced on the server. */
  hasEntitlement: boolean;
  /** Category allowlist in force (remote config, or the default above). */
  supportedCategories?: readonly string[];
}

/** True only for a plain https remote image reference. Rejects data:, file:,
 *  content:, javascript:, and anything that is not parseable as a URL. */
export function isSupportedGarmentImageUrl(value: string | null | undefined): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Single decision point. Order matters and is deliberate: feature control is
 * evaluated before entitlement so a globally disabled feature never renders
 * as "buy K+ to unlock", and item-shape problems are reported before either
 * so we never invite an upgrade for an item that could not be tried on anyway.
 */
export function evaluateVtoEligibility(input: VtoEligibilityInput): VtoEligibility {
  const supported = input.supportedCategories ?? DEFAULT_VTO_SUPPORTED_CATEGORIES;

  if (typeof input.productRef !== 'string' || !input.productRef.trim()) {
    return { eligible: false, reason: 'invalid_product_reference' };
  }

  const canonical = toCanonicalVtoCategory(input.category);
  const slot = resolveVtoGarmentSlot(canonical);
  if (!slot || !supported.includes(canonical)) {
    return { eligible: false, reason: 'unsupported_category' };
  }

  if (
    input.ownedMediaReady !== true
    && input.inlineMediaReady !== true
    && !isSupportedGarmentImageUrl(input.imageUrl)
  ) {
    return { eligible: false, reason: 'missing_garment_image' };
  }

  if (!input.featureEnabled) {
    return { eligible: false, reason: 'feature_disabled' };
  }

  if (!input.hasEntitlement) {
    return { eligible: false, reason: 'entitlement_required' };
  }

  return { eligible: true, slot };
}
