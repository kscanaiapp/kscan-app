/**
 * Server-authoritative VTO eligibility.
 *
 * Category canonicalization reuses normalizeCategory from
 * _shared/scanHelpers.ts -- the same taxonomy Scanner and Commerce already
 * speak -- so VTO does not invent a second category vocabulary.
 *
 * The client has a compact mirror of this in services/vto/vtoEligibility.ts
 * for UX only. If they ever disagree, this one wins and the request is
 * refused; __tests__/vtoEligibilityParity.test.js exists so that disagreement
 * shows up as a failing test rather than as a puzzling refusal in the field.
 */

import { normalizeCategory } from '../_shared/scanHelpers.ts';
import type { VtoGarmentSlot, VtoIneligibleReason } from './vtoContract.ts';

const SLOT_BY_CANONICAL: Readonly<Record<string, VtoGarmentSlot>> = {
  top: 'top',
  outerwear: 'top',
  blazer: 'top',
  dress: 'full_body',
  jumpsuit: 'full_body',
  pants: 'bottom',
  skirt: 'bottom',
};

/**
 * VTO-LOCAL SKIRT RECOGNITION (VTO2-D03). The shared Scanner/Commerce
 * normalizeCategory has no skirt rule, so "pleated skirt" falls through as the
 * raw string and VTO could never serve it as a lower garment. Changing the
 * shared taxonomy would move Scanner ranking and commerce routing, so the rule
 * lives here instead, applied ONLY when the shared taxonomy did not already
 * claim the string (a "skirt dress" stays a dress; a "blouse and skirt set"
 * stays a top). A suit is a two-piece and is never collapsed to its skirt.
 * The client mirror (services/vto/vtoEligibility.ts) applies the identical rule;
 * the parity test pins the agreement.
 */
const VTO_SKIRT_PATTERN = /\b(skirts?|skorts?|miniskirts?|maxiskirts?)\b/;
const VTO_SKIRT_EXCLUSION = /\bsuits?\b/;
const SHARED_TAXONOMY_TOKENS: ReadonlySet<string> = new Set([
  'blazer', 'outerwear', 'dress', 'pants', 'top', 'footwear', 'bag', 'accessory', 'NON_FASHION', '',
]);

export function toCanonicalVtoCategory(input: string | null | undefined): string {
  const canonical = normalizeCategory(input);
  if (SHARED_TAXONOMY_TOKENS.has(canonical)) return canonical;
  if (VTO_SKIRT_PATTERN.test(canonical) && !VTO_SKIRT_EXCLUSION.test(canonical)) return 'skirt';
  return canonical;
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
  if (SHARED_TAXONOMY_TOKENS.has(canonical)) return 'other';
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

export function resolveVtoGarmentSlot(canonical: string): VtoGarmentSlot | null {
  return SLOT_BY_CANONICAL[canonical] ?? null;
}

/**
 * Garment image references VTO will accept. https only: a data:, file:,
 * content:, or http: reference is either not a retailer image or is an
 * attempt to make the server fetch something it should not.
 */
export function isSupportedGarmentImageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    return new URL(value.trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

export interface ServerEligibilityInput {
  category: unknown;
  garmentImageUrl: unknown;
  productRef: unknown;
  supportedCategories: readonly string[];
  /**
   * True ONLY when the orchestrator already holds a validated inline garment
   * (the `user_supplied_garment` source, see vtoUserSuppliedGarment.ts). No URL
   * exists to judge, so the URL rule is skipped. Category canonicalization and the
   * supported-category allowlist are NOT skipped: they apply identically.
   */
  inlineGarmentMedia?: boolean;
}

export type ServerEligibility =
  | { eligible: true; slot: VtoGarmentSlot; canonicalCategory: string; garmentImageUrl: string }
  | { eligible: false; reason: VtoIneligibleReason };

export function evaluateServerVtoEligibility(input: ServerEligibilityInput): ServerEligibility {
  if (typeof input.productRef !== 'string' || !input.productRef.trim()) {
    return { eligible: false, reason: 'invalid_product_reference' };
  }
  const canonical = toCanonicalVtoCategory(
    typeof input.category === 'string' ? input.category : null,
  );
  const slot = resolveVtoGarmentSlot(canonical);
  if (!slot || !input.supportedCategories.includes(canonical)) {
    return { eligible: false, reason: 'unsupported_category' };
  }
  if (input.inlineGarmentMedia === true) {
    return { eligible: true, slot, canonicalCategory: canonical, garmentImageUrl: '' };
  }
  if (!isSupportedGarmentImageUrl(input.garmentImageUrl)) {
    return { eligible: false, reason: 'missing_garment_image' };
  }
  return {
    eligible: true,
    slot,
    canonicalCategory: canonical,
    garmentImageUrl: (input.garmentImageUrl as string).trim(),
  };
}
