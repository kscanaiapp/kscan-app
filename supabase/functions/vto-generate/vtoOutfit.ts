/**
 * VTO Evolution 2.0 -- versioned OUTFIT request resolution.
 *
 * An outfit request replaces the single `garment` field with:
 *
 *   outfit: {
 *     version: 1,
 *     garments: [
 *       { slot: 'top',    garment: { productRef, imageUrl, category } },
 *       { slot: 'bottom', garment: { source: { type: 'closet_item', closetItemId } } },
 *     ],
 *   }
 *
 * It is ADDITIVE. A request without `outfit` never reaches this file and is
 * handled exactly as before, so a released client is unaffected.
 *
 * EVERY GARMENT STANDS ON ITS OWN. Each entry is resolved through the same
 * authority its single-garment equivalent uses:
 *   - a Closet reference through resolveOwnedVtoGarment (actor-scoped: a
 *     foreign or deleted item is refused, and no caller URL is consumed);
 *   - a user-supplied garment through resolveUserSuppliedVtoGarment (hash
 *     recomputed, never believed);
 *   - a commerce garment through the SSRF topology check and the https rule.
 * Then the SERVER derives each garment's slot from its canonical category and
 * refuses any entry whose declared slot disagrees. A client therefore cannot
 * label trousers as a top, cannot submit a fabricated top to unlock a
 * bottom-only generation, and cannot pair a dress with anything.
 *
 * WHAT THIS FILE DOES NOT DO. It does not decide whether the PROVIDER can
 * serve the shape (the handler checks the selected provider's declared
 * `outfitCapability` before any reservation), it does not reserve, and it never
 * calls a provider. It is shape + authority only.
 */

import {
  VTO_OUTFIT_CONTRACT_VERSION,
  VTO_OUTFIT_MAX_GARMENTS,
  type VtoFailureCode,
  type VtoGarmentSlot,
  type VtoOutfitShape,
  type VtoProviderBottomGarment,
} from './vtoContract.ts';
import { isSupportedGarmentImageUrl, resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vtoEligibility.ts';
import type { VtoOutfitFeatureConfig } from './vtoFeatureControl.ts';
import type { OwnedVtoResolution } from './vtoOwnedGarment.ts';
import {
  isUserSuppliedVtoGarmentSource,
  type UserSuppliedVtoGarmentResolution,
} from './vtoUserSuppliedGarment.ts';
import type { assertSafeRemoteMediaUrl } from '../_shared/net/safeRemoteMedia.ts';

const SLOTS: readonly VtoGarmentSlot[] = ['top', 'bottom', 'full_body'];
const PRODUCT_REF_MAX_CHARS = 512;

export type VtoOutfitGarmentSourceEcho =
  | { type: 'commerce_product' }
  | { type: 'closet_item'; closetItemId: string }
  | { type: 'user_supplied_garment' };

export interface ResolvedVtoOutfitGarment {
  slot: VtoGarmentSlot;
  canonicalCategory: string;
  productRef: string;
  /** Normalized, topology-checked https URL; '' for an inline garment. */
  garmentImageUrl: string;
  /** Validated inline JPEG for a user-supplied garment. Request-scoped. */
  garmentDataUri?: string;
  /** Stable identity for the reservation key. Never bytes, never a signed URL. */
  mediaIdentity: string;
  source: VtoOutfitGarmentSourceEcho;
}

export type VtoOutfitResolution =
  | {
    ok: true;
    shape: VtoOutfitShape;
    /** The garment submitted in the provider's primary slot. */
    primary: ResolvedVtoOutfitGarment;
    /** The lower garment of a paired outfit, already in provider-input form. */
    bottom?: ResolvedVtoOutfitGarment;
    /** Composite identities for the idempotency key: slot-ordered, so the
     *  same outfit always produces the same key and a different outfit never
     *  collides with a single-garment request for one of its pieces. */
    productRefIdentity: string;
    mediaIdentity: string;
  }
  | { ok: false; code: VtoFailureCode; stage: string; detail?: string };

export interface VtoOutfitResolverContext {
  actorId: string;
  /** Allowlist for the primary (top / full_body) slot -- the existing one. */
  supportedCategories: readonly string[];
  outfit: VtoOutfitFeatureConfig;
  resolveOwned: (actorId: string, itemId: unknown) => Promise<OwnedVtoResolution>;
  resolveSupplied: (garment: Record<string, unknown>) => Promise<UserSuppliedVtoGarmentResolution>;
  assertSafeUrl: typeof assertSafeRemoteMediaUrl;
}

/** True when the body uses the outfit contract at all (even malformed). */
export function isVtoOutfitRequest(body: Record<string, unknown>): boolean {
  return body.outfit !== undefined;
}

/** How many entries name the inline (user-supplied) source. Read before any
 *  validation, only so the handler can pick the body ceiling. */
export function countInlineOutfitGarments(outfit: unknown): number {
  const garments = (outfit as { garments?: unknown } | null | undefined)?.garments;
  if (!Array.isArray(garments)) return 0;
  let count = 0;
  for (const entry of garments.slice(0, VTO_OUTFIT_MAX_GARMENTS + 1)) {
    const source = (entry as { garment?: { source?: unknown } } | null)?.garment?.source;
    if (isUserSuppliedVtoGarmentSource(source)) count += 1;
  }
  return count;
}

function refuse(code: VtoFailureCode, stage: string, detail?: string): VtoOutfitResolution {
  return detail ? { ok: false, code, stage, detail } : { ok: false, code, stage };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Pure shape validation: version, entry count, declared slots, conflicts and
 * the operator's bottom-only switch. Runs before ANY garment is resolved, so a
 * malformed or conflicting outfit costs no Closet read and no URL signing.
 */
export function validateVtoOutfitShape(
  outfit: unknown,
  config: VtoOutfitFeatureConfig,
):
  | { ok: true; shape: VtoOutfitShape; entries: { slot: VtoGarmentSlot; garment: Record<string, unknown> }[] }
  | { ok: false; code: VtoFailureCode; stage: string; detail?: string } {
  if (!isPlainObject(outfit)) return { ok: false, code: 'invalid_garment_input', stage: 'outfit_shape', detail: 'not_object' };
  if (outfit.version !== VTO_OUTFIT_CONTRACT_VERSION) {
    return { ok: false, code: 'invalid_garment_input', stage: 'outfit_shape', detail: 'unsupported_version' };
  }
  const garments = outfit.garments;
  if (!Array.isArray(garments) || garments.length < 1 || garments.length > VTO_OUTFIT_MAX_GARMENTS) {
    return { ok: false, code: 'invalid_garment_input', stage: 'outfit_shape', detail: 'garment_count' };
  }
  const entries: { slot: VtoGarmentSlot; garment: Record<string, unknown> }[] = [];
  const seen = new Set<VtoGarmentSlot>();
  let inline = 0;
  for (const entry of garments) {
    if (!isPlainObject(entry) || !isPlainObject(entry.garment)) {
      return { ok: false, code: 'invalid_garment_input', stage: 'outfit_shape', detail: 'entry_shape' };
    }
    const slot = entry.slot;
    if (typeof slot !== 'string' || !(SLOTS as readonly string[]).includes(slot)) {
      return { ok: false, code: 'invalid_garment_input', stage: 'outfit_shape', detail: 'slot_unknown' };
    }
    if (seen.has(slot as VtoGarmentSlot)) {
      return { ok: false, code: 'invalid_garment_input', stage: 'outfit_slot_conflict', detail: 'slot_repeated' };
    }
    seen.add(slot as VtoGarmentSlot);
    if (isUserSuppliedVtoGarmentSource(entry.garment.source)) inline += 1;
    entries.push({ slot: slot as VtoGarmentSlot, garment: entry.garment });
  }
  // One inline garment keeps the body inside the existing derived ceiling
  // (person + one garment + envelope). A second would need a new ceiling, and
  // no product surface produces two device-local garments for one look.
  if (inline > 1) {
    return { ok: false, code: 'invalid_garment_input', stage: 'outfit_shape', detail: 'inline_limit' };
  }
  // A full-body garment occupies every slot this contract has.
  if (seen.has('full_body') && entries.length > 1) {
    return { ok: false, code: 'unsupported_category', stage: 'outfit_slot_conflict', detail: 'full_body_combined' };
  }
  let shape: VtoOutfitShape;
  if (seen.has('full_body')) shape = 'full_body';
  else if (seen.has('top') && seen.has('bottom')) shape = 'top_bottom';
  else if (seen.has('top')) shape = 'top';
  else shape = 'bottom';
  if (shape === 'bottom' && !config.allowBottomOnly) {
    return { ok: false, code: 'unsupported_category', stage: 'outfit_bottom_only', detail: 'bottom_only_disabled' };
  }
  return { ok: true, shape, entries };
}

async function resolveEntry(
  slot: VtoGarmentSlot,
  garment: Record<string, unknown>,
  ctx: VtoOutfitResolverContext,
): Promise<{ ok: true; value: ResolvedVtoOutfitGarment } | { ok: false; code: VtoFailureCode; stage: string; detail?: string }> {
  let productRef: unknown;
  let category: unknown;
  let rawUrl: unknown = '';
  let garmentDataUri: string | undefined;
  let mediaIdentity = '';
  let source: VtoOutfitGarmentSourceEcho;

  if (isUserSuppliedVtoGarmentSource(garment.source)) {
    const resolved = await ctx.resolveSupplied(garment);
    if (resolved.ok === false) {
      return { ok: false, code: resolved.code, stage: 'outfit_user_supplied_garment', detail: resolved.detail };
    }
    productRef = resolved.garment.productRef;
    category = resolved.garment.category;
    garmentDataUri = resolved.garment.garmentDataUri;
    mediaIdentity = resolved.garment.mediaIdentity;
    source = { type: 'user_supplied_garment' };
  } else if (garment.source !== undefined) {
    const declared = garment.source as { type?: unknown; closetItemId?: unknown } | null;
    if (!isPlainObject(declared) || declared.type !== 'closet_item') {
      return { ok: false, code: 'invalid_garment_input', stage: 'outfit_garment_source' };
    }
    // Ownership is resolved from the verified actor, never from the body:
    // a foreign, deleted or not-ready item is refused here.
    const resolved = await ctx.resolveOwned(ctx.actorId, declared.closetItemId);
    if (resolved.ok === false) return { ok: false, code: resolved.code, stage: 'outfit_owned_garment' };
    productRef = resolved.garment.productRef;
    category = resolved.garment.category;
    rawUrl = resolved.garment.imageUrl;
    mediaIdentity = resolved.garment.mediaIdentity;
    source = { type: 'closet_item', closetItemId: resolved.garment.source.closetItemId };
  } else {
    productRef = garment.productRef;
    category = garment.category;
    rawUrl = garment.imageUrl;
    source = { type: 'commerce_product' };
  }

  if (typeof productRef !== 'string' || !productRef.trim() || productRef.length > PRODUCT_REF_MAX_CHARS) {
    return { ok: false, code: 'invalid_garment_input', stage: 'outfit_product_reference' };
  }

  let garmentImageUrl = '';
  if (garmentDataUri === undefined) {
    // SEC-KPLUS-002, per garment: topology first, then the https rule.
    const checked = ctx.assertSafeUrl(rawUrl);
    if (!checked.ok) {
      return { ok: false, code: 'invalid_garment_input', stage: 'outfit_garment_url_safety', detail: checked.reason };
    }
    if (!isSupportedGarmentImageUrl(checked.url)) {
      return { ok: false, code: 'invalid_garment_input', stage: 'outfit_garment_url' };
    }
    garmentImageUrl = checked.url.trim();
    if (!mediaIdentity) mediaIdentity = garmentImageUrl;
  }

  // The SERVER derives the slot. A declared slot that disagrees is refused --
  // this is what stops trousers being labelled 'top' to unlock bottom-only.
  const canonicalCategory = toCanonicalVtoCategory(typeof category === 'string' ? category : null);
  const derivedSlot = resolveVtoGarmentSlot(canonicalCategory);
  if (!derivedSlot) return { ok: false, code: 'unsupported_category', stage: 'outfit_category' };
  if (derivedSlot !== slot) {
    return { ok: false, code: 'invalid_garment_input', stage: 'outfit_slot_mismatch' };
  }
  const allowlist = slot === 'bottom' ? ctx.outfit.bottomCategories : ctx.supportedCategories;
  if (!allowlist.includes(canonicalCategory)) {
    return { ok: false, code: 'unsupported_category', stage: 'outfit_category' };
  }

  return {
    ok: true,
    value: {
      slot,
      canonicalCategory,
      productRef: productRef.trim(),
      garmentImageUrl,
      ...(garmentDataUri !== undefined ? { garmentDataUri } : {}),
      mediaIdentity,
      source,
    },
  };
}

export async function resolveVtoOutfit(
  outfit: unknown,
  ctx: VtoOutfitResolverContext,
): Promise<VtoOutfitResolution> {
  const shaped = validateVtoOutfitShape(outfit, ctx.outfit);
  if (!shaped.ok) return refuse(shaped.code, shaped.stage, shaped.detail);

  const resolved: ResolvedVtoOutfitGarment[] = [];
  for (const entry of shaped.entries) {
    const result = await resolveEntry(entry.slot, entry.garment, ctx);
    if (!result.ok) return refuse(result.code, result.stage, result.detail);
    resolved.push(result.value);
  }

  // The same piece twice is not an outfit; and two different references that
  // resolve to the same media are one garment wearing two names.
  if (resolved.length === 2) {
    const [a, b] = resolved;
    if (a.productRef === b.productRef || a.mediaIdentity === b.mediaIdentity) {
      return refuse('invalid_garment_input', 'outfit_duplicate_garment');
    }
  }

  const bySlot = (slot: VtoGarmentSlot) => resolved.find((g) => g.slot === slot);
  const ordered = (['top', 'full_body', 'bottom'] as const)
    .map(bySlot)
    .filter((g): g is ResolvedVtoOutfitGarment => Boolean(g));
  const productRefIdentity = `outfit:v${VTO_OUTFIT_CONTRACT_VERSION}|`
    + ordered.map((g) => `${g.slot}=${g.productRef}`).join('|');
  const mediaIdentity = `outfit:v${VTO_OUTFIT_CONTRACT_VERSION}|`
    + ordered.map((g) => `${g.slot}=${g.mediaIdentity}`).join('|');

  if (shaped.shape === 'top_bottom') {
    return {
      ok: true, shape: 'top_bottom', primary: bySlot('top')!, bottom: bySlot('bottom')!,
      productRefIdentity, mediaIdentity,
    };
  }
  return { ok: true, shape: shaped.shape, primary: ordered[0], productRefIdentity, mediaIdentity };
}

/** Provider-input form of a resolved lower garment. */
export function toProviderBottomGarment(g: ResolvedVtoOutfitGarment): VtoProviderBottomGarment {
  return {
    garmentImageUrl: g.garmentImageUrl,
    ...(g.garmentDataUri !== undefined ? { garmentDataUri: g.garmentDataUri } : {}),
    canonicalCategory: g.canonicalCategory,
  };
}

/** True when the provider can serve the shape. Absent capability = no. */
export function providerSupportsOutfitShape(
  shape: VtoOutfitShape,
  capability: { pairedTopBottom: boolean; bottomOnly: boolean } | undefined,
): boolean {
  if (shape === 'top' || shape === 'full_body') return true;
  if (!capability) return false;
  if (shape === 'top_bottom') return capability.pairedTopBottom === true;
  return capability.bottomOnly === true;
}
