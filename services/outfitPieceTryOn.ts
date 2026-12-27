import { canOfferOwnedClosetVto, ownedClosetVtoCategory } from './vto/vtoOwnedGarment';
import { resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vto/vtoEligibility';
import type { ResolvedLookItem } from './privateDressingRoomCoordinator';

/** The body region each outfit role is tried on as. Shoes and accessories have none. */
const TRY_ON_SLOT: Partial<Record<ResolvedLookItem['slot'], string>> = {
  top: 'top',
  outerwear: 'top',
  bottom: 'bottom',
  dress: 'full_body',
};

/**
 * Offer try-on for a piece only when it would be worn in the role the outfit gives
 * it. A denim skirt filed under the group "dress" is a bottom in the outfit but
 * would be tried on as a full dress, which is a wrong and billable result. Its stored
 * group has to agree too, because an older server still decides by the group.
 */
export function canTryOnOutfitPiece({ slot, item }: ResolvedLookItem): boolean {
  return !!item
    && canOfferOwnedClosetVto(item)
    && resolveVtoGarmentSlot(ownedClosetVtoCategory(item)) === TRY_ON_SLOT[slot]
    && !(slot === 'bottom' && toCanonicalVtoCategory(item.category) === 'dress');
}
