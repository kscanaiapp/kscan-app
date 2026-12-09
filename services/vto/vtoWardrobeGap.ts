// VTO Evolution 2.1 -- Wardrobe Gap visualization.
//
// "Would this jacket work with what I already own?" The server's existing
// Complete the Look authority (stylechat-generate, `completeTheLook` in the
// advice metadata) has already answered in structure: up to three
// occasion-directed looks around ONE anchor, built only from server-authorized
// candidates whose relationship is 'owned', with the roles nothing fills
// reported as missing. This module turns that structure into at most three
// try-on-ready candidate outfits around the potential purchase.
//
// TRUTHFULNESS
//   - Owned references must RESOLVE to a real Closet garment through the
//     caller's resolver (actor-scoped, read-only). An id that does not resolve
//     is dropped and the look says so; it is never swapped for another item.
//   - The purchase is the launched product itself. No other product, price,
//     stock, retailer or sponsorship is introduced here; shopping for a
//     missing role stays with the existing commerce surfaces on request.
//   - "Missing" is scoped exactly as the server scoped it: only when the
//     server's census proved it absent may the copy say the Closet lacks it.
//   - No percentage match is computed or shown. Rationale is closed codes.
//   - Nothing is generated here. Only the ONE look the customer selects can be
//     tried on, through the existing single or paired request.

import type { VtoGarmentInput } from '../../types/vto';
import {
  composeVtoLook,
  type VtoLookComposition,
  type VtoLookPieceInput,
} from './vtoLookComposition';
import type { VtoOutfitGates } from './vtoOutfitSelection';

export const VTO_WARDROBE_GAP_MAX_LOOKS = 3;
const MAX_OWNED_PER_LOOK = 4;
const OCCASIONS = ['casual', 'smart_casual', 'evening'] as const;
const ROLES = ['base', 'mid', 'outer', 'bottom', 'shoe', 'one_piece', 'accessory'] as const;
type Occasion = (typeof OCCASIONS)[number];
type Role = (typeof ROLES)[number];

/** Category the composer understands for a MISSING role (no garment exists). */
const ROLE_CATEGORY: Readonly<Record<Role, string>> = {
  base: 'top',
  mid: 'top',
  outer: 'outerwear',
  bottom: 'pants',
  shoe: 'footwear',
  one_piece: 'dress',
  accessory: 'accessory',
};

export interface VtoCompleteTheLookLook {
  lookId: string;
  occasion: Occasion;
  ownedItems: { candidateId: string; role: Role }[];
  missingRoles: Role[];
  missingEvidenceIsExhaustive: boolean;
}

/**
 * Strict read of the server's `completeTheLook` metadata. Anything malformed
 * is dropped (a look) or rejected (the payload); nothing is repaired or
 * defaulted into a claim.
 */
export function parseCompleteTheLookMetadata(raw: unknown): VtoCompleteTheLookLook[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const record = raw as Record<string, unknown>;
  if (record.contractVersion !== 'elise_complete_the_look_v1' || !Array.isArray(record.looks)) return [];
  const out: VtoCompleteTheLookLook[] = [];
  const seen = new Set<string>();
  for (const entry of record.looks) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const look = entry as Record<string, unknown>;
    const lookId = typeof look.lookId === 'string' ? look.lookId.trim().slice(0, 40) : '';
    if (!lookId || seen.has(lookId)) continue;
    if (!(OCCASIONS as readonly unknown[]).includes(look.occasion)) continue;
    if (!Array.isArray(look.ownedItems) || !Array.isArray(look.missingRoles)) continue;
    const ownedItems = look.ownedItems
      .filter((item): item is { candidateId: string; role: Role } =>
        Boolean(item) && typeof item === 'object' &&
        typeof (item as Record<string, unknown>).candidateId === 'string' &&
        ((item as Record<string, unknown>).candidateId as string).length > 0 &&
        (ROLES as readonly unknown[]).includes((item as Record<string, unknown>).role))
      .slice(0, MAX_OWNED_PER_LOOK)
      .map((item) => ({ candidateId: item.candidateId, role: item.role }));
    const missingRoles = look.missingRoles.filter((r): r is Role => (ROLES as readonly unknown[]).includes(r));
    seen.add(lookId);
    out.push({
      lookId,
      occasion: look.occasion as Occasion,
      ownedItems,
      missingRoles,
      // Only an explicit true may widen the claim.
      missingEvidenceIsExhaustive: look.missingEvidenceIsExhaustive === true,
    });
    if (out.length === VTO_WARDROBE_GAP_MAX_LOOKS) break;
  }
  return out;
}

export type VtoWardrobeGapRationale =
  | 'built_on_purchase'
  | 'uses_owned_pieces'
  | 'needs_missing_piece'
  | 'owned_reference_unavailable';

export interface VtoWardrobeGapCandidate {
  lookId: string;
  occasion: Occasion;
  composition: VtoLookComposition;
  /** Closet item ids the look uses (resolved), in the server's order. */
  ownedClosetItemIds: string[];
  /** Server candidate ids that did not resolve to a Closet garment. */
  unresolvedOwnedRefs: number;
  missingRoles: Role[];
  missingEvidenceIsExhaustive: boolean;
  rationale: VtoWardrobeGapRationale[];
}

/**
 * Build the candidate outfits. `resolveOwned` maps a server candidate id to
 * the customer's Closet garment, or null. It must only ever return
 * Closet-sourced garments; anything else is treated as unresolved.
 */
export function buildVtoWardrobeGapCandidates(input: {
  purchase: VtoGarmentInput;
  looks: readonly VtoCompleteTheLookLook[];
  resolveOwned: (candidateId: string) => VtoGarmentInput | null;
  gates: VtoOutfitGates;
}): VtoWardrobeGapCandidate[] {
  const { purchase, gates } = input;
  // The purchase is a commerce product: not a Closet item, not a device-local
  // garment photo. Anything else is not a potential purchase.
  if (purchase.source || !purchase.commerceSource) return [];
  return input.looks.slice(0, VTO_WARDROBE_GAP_MAX_LOOKS).map((look) => {
    const pieces: VtoLookPieceInput[] = [
      { pieceId: 'purchase', category: purchase.category, label: null, garment: purchase, origin: 'anchor', identity: 'exact' },
    ];
    const ownedClosetItemIds: string[] = [];
    let unresolved = 0;
    look.ownedItems.forEach((item, index) => {
      const garment = input.resolveOwned(item.candidateId);
      if (!garment || garment.source?.type !== 'closet_item') {
        unresolved += 1;
        return;
      }
      ownedClosetItemIds.push(garment.source.closetItemId);
      pieces.push({
        pieceId: `owned_${index}`,
        category: garment.category,
        label: null,
        garment,
        origin: 'owned',
        // The server named this exact owned item for this look.
        identity: 'exact',
      });
    });
    look.missingRoles.forEach((role, index) => {
      pieces.push({
        pieceId: `missing_${index}`,
        category: ROLE_CATEGORY[role],
        label: null,
        garment: null,
        origin: 'none',
        identity: 'exact',
        missing: true,
      });
    });
    const rationale: VtoWardrobeGapRationale[] = ['built_on_purchase'];
    if (ownedClosetItemIds.length) rationale.push('uses_owned_pieces');
    if (look.missingRoles.length) rationale.push('needs_missing_piece');
    if (unresolved) rationale.push('owned_reference_unavailable');
    return {
      lookId: look.lookId,
      occasion: look.occasion,
      composition: composeVtoLook(pieces, gates),
      ownedClosetItemIds,
      unresolvedOwnedRefs: unresolved,
      missingRoles: look.missingRoles,
      missingEvidenceIsExhaustive: look.missingEvidenceIsExhaustive,
      rationale,
    };
  });
}

/**
 * The customer's pick. Returns the ONE selection to try on, or null when the
 * look cannot be visualized. Calling this generates nothing; the caller hands
 * the selection to the Studio, and the try-on is a separate tap.
 */
export function selectVtoWardrobeGapLook(
  candidates: readonly VtoWardrobeGapCandidate[],
  lookId: string,
): VtoWardrobeGapCandidate | null {
  const found = candidates.find((c) => c.lookId === lookId);
  return found && found.composition.visualizable ? found : null;
}

export const VTO_WARDROBE_GAP_COPY = Object.freeze({
  title: 'With what you own',
  occasions: Object.freeze({ casual: 'Casual', smart_casual: 'Smart casual', evening: 'Evening' }),
  rationale: Object.freeze({
    built_on_purchase: 'Built around this item',
    uses_owned_pieces: 'Uses pieces from your Closet',
    needs_missing_piece: 'Needs a piece',
    owned_reference_unavailable: 'One suggested piece is no longer in your Closet',
  }),
  missingScoped: 'Not among the pieces we reviewed',
  missingExhaustive: 'Not in your Closet',
  tryThisLook: 'Try on this look',
  notVisualizable: 'Styling idea only. This look cannot be tried on yet.',
  disclaimer: 'Suggestions use your Closet and this item only. Try-on images are AI visualizations and do not show fit or size.',
});
