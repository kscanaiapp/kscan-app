// VTO Evolution 2.1 -- look composition: the one deterministic core behind
// Outfit Transfer, Wardrobe Gap visualization and Garment Replacement.
//
// WHAT IT ANSWERS. Given the pieces of a look (an inspiration photo's observed
// garments, a Complete the Look / Concierge look around a potential purchase,
// or a replacement proposal) and the garment the customer CHOSE for each, it
// returns:
//   - the validated VTO 2.0 selection (top / bottom / full body),
//   - the truthful status of every piece (exact product, confirmed owned,
//     owned alternative, similar alternative, missing, unsupported, unresolved),
//   - whether the selection can be visualized under the CURRENT contract, and
//   - an honest label for the whole look: 'exact', 'reconstructed' or
//     'styling_only'.
//
// WHAT IT NEVER DOES. It starts no generation, reserves nothing, reads no
// storage and calls no network or model. It never invents a garment: a piece
// with no chosen garment stays unresolved or missing. It never evicts a placed
// garment to make room for another -- a conflict is reported, not resolved
// silently. It never calls a piece "owned" unless the chosen garment is a
// Closet item, and never calls a look "exact" when it contains an alternative,
// an unsupported piece or a gap. Shoes, bags, accessories and extra layers stay
// in the advisory description; they are never claimed as visualized.
//
// Generation, when the customer asks for it, is the SAME governed request the
// VTO 2.0 sheet already makes: one garment, or one top + one bottom.

import type { VtoGarmentInput, VtoGarmentSlot } from '../../types/vto';
import { isSupportedGarmentImageUrl, resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vtoEligibility';
import {
  EMPTY_VTO_OUTFIT_SELECTION,
  placeVtoOutfitGarment,
  resolveVtoOutfitRequestPlan,
  vtoGarmentIdentity,
  type VtoOutfitGates,
  type VtoOutfitRequestPlan,
  type VtoOutfitSelection,
} from './vtoOutfitSelection';

export const VTO_LOOK_COMPOSITION_VERSION = 1;
/** A look is bounded: an inspiration photo or a Concierge look never yields
 *  more than this many pieces into one composition. */
export const VTO_LOOK_MAX_PIECES = 8;

/** Where the chosen garment came from. 'none' = nothing chosen (yet). */
export type VtoLookPieceOrigin = 'anchor' | 'owned' | 'commerce' | 'user_supplied' | 'none';

/**
 * How the chosen garment relates to the piece it stands for.
 *   exact       -- it IS that piece (the launched product; the owned item the
 *                  Concierge look named; a product identity an existing
 *                  authority established).
 *   alternative -- it stands in for an observed piece it is not.
 */
export type VtoLookPieceIdentity = 'exact' | 'alternative';

export type VtoLookPieceStatus =
  | 'exact_product'
  | 'confirmed_owned'
  | 'owned_alternative'
  | 'similar_alternative'
  | 'missing'
  | 'unsupported'
  | 'unresolved';

export type VtoLookPieceReason =
  | 'not_visualizable' // footwear, bags, accessories, unknown kinds
  | 'extra_layer' // a second upper/lower piece: one per slot is visualized
  | 'slot_conflict' // would displace a piece already placed (e.g. dress + trousers)
  | 'slot_mismatch' // the chosen garment does not occupy the piece's slot
  | 'ownership_unverified' // "owned" without a Closet source
  | 'unsafe_media' // commerce/anchor garment without a supported https image
  | 'inline_limit' // a second device-local garment
  | 'category_not_enabled' // recognised, but not enabled by the remote row
  | 'not_chosen' // no garment chosen for this piece
  | 'gap'; // a role the look needs and nothing reviewed fills

export interface VtoLookPieceInput {
  /** Stable id within the look: an observation id, a card id, 'anchor'. */
  pieceId: string;
  /** The category of the PIECE (observed or declared), not of the chosen garment. */
  category: string;
  /** Short display label, already safe to show (never model prose). */
  label: string | null;
  /** The validated garment the customer chose for this piece, or null. */
  garment: VtoGarmentInput | null;
  origin: VtoLookPieceOrigin;
  identity: VtoLookPieceIdentity;
  /** A role the look needs that nothing fills (Complete the Look gap). */
  missing?: boolean;
}

export interface VtoLookPieceOutcome {
  pieceId: string;
  label: string | null;
  slot: VtoGarmentSlot | null;
  status: VtoLookPieceStatus;
  reason: VtoLookPieceReason | null;
  origin: VtoLookPieceOrigin;
  /** Identity of the garment that will be sent, when the piece is placed. */
  garmentIdentity: string | null;
  /** True only when this piece is part of the visualizable selection. */
  visualized: boolean;
}

export type VtoLookLabel = 'exact' | 'reconstructed' | 'styling_only';

export interface VtoLookComposition {
  version: typeof VTO_LOOK_COMPOSITION_VERSION;
  selection: VtoOutfitSelection;
  requestPlan: VtoOutfitRequestPlan;
  visualizable: boolean;
  label: VtoLookLabel;
  pieces: VtoLookPieceOutcome[];
  /** Identity of the visualizable selection (VTO 2.0 key), or '' when none. */
  selectionKey: string;
  /** Pieces dropped because the look exceeded VTO_LOOK_MAX_PIECES. */
  truncated: number;
}

const UPPER_LAYER_ORDER: Readonly<Record<string, number>> = { outerwear: 0, blazer: 1, top: 2 };

function pieceSlot(piece: VtoLookPieceInput): { canonical: string; slot: VtoGarmentSlot | null } {
  const canonical = toCanonicalVtoCategory(piece.category);
  return { canonical, slot: resolveVtoGarmentSlot(canonical) };
}

function statusFor(piece: VtoLookPieceInput): VtoLookPieceStatus {
  switch (piece.origin) {
    case 'anchor':
      // The piece the look is built around: a product the customer launched,
      // or an item they own.
      return piece.garment?.source?.type === 'closet_item' ? 'confirmed_owned' : 'exact_product';
    case 'owned':
      return piece.identity === 'exact' ? 'confirmed_owned' : 'owned_alternative';
    case 'commerce':
    case 'user_supplied':
      return piece.identity === 'exact' ? 'exact_product' : 'similar_alternative';
    default:
      return 'unresolved';
  }
}

/** Why a chosen garment cannot stand for its piece, before placement. */
function garmentRefusal(piece: VtoLookPieceInput, slot: VtoGarmentSlot, gates: VtoOutfitGates): VtoLookPieceReason | null {
  const garment = piece.garment!;
  const garmentCanonical = toCanonicalVtoCategory(garment.category);
  const garmentSlot = resolveVtoGarmentSlot(garmentCanonical);
  if (garmentSlot !== slot) return 'slot_mismatch';
  const source = garment.source?.type;
  if (piece.origin === 'owned' && source !== 'closet_item') return 'ownership_unverified';
  if ((piece.origin === 'commerce' || piece.origin === 'user_supplied') && source === 'closet_item') {
    return 'ownership_unverified';
  }
  if (piece.origin === 'user_supplied' && source !== 'user_supplied_garment') return 'ownership_unverified';
  if ((piece.origin === 'anchor' || piece.origin === 'commerce') && !source && !isSupportedGarmentImageUrl(garment.imageUrl)) {
    return 'unsafe_media';
  }
  const allowlist = slot === 'bottom' ? gates.bottomCategories : gates.supportedCategories;
  if (!allowlist.includes(garmentCanonical)) return 'category_not_enabled';
  return null;
}

/**
 * Deterministic placement order: the anchor first (it is the reason the look
 * exists), then one-piece garments, then upper pieces outermost-first (a
 * blazer over a shirt is what defines the silhouette), then lower pieces, then
 * everything else in input order. Ties keep input order.
 */
function placementOrder(pieces: VtoLookPieceInput[]): VtoLookPieceInput[] {
  const rank = (piece: VtoLookPieceInput): number => {
    if (piece.origin === 'anchor') return 0;
    const { canonical, slot } = pieceSlot(piece);
    if (slot === 'full_body') return 1;
    if (slot === 'top') return 2 + (UPPER_LAYER_ORDER[canonical] ?? 3) / 10;
    if (slot === 'bottom') return 3;
    return 4;
  };
  return pieces
    .map((piece, index) => ({ piece, index, r: rank(piece) }))
    .sort((a, b) => a.r - b.r || a.index - b.index)
    .map((entry) => entry.piece);
}

export function composeVtoLook(input: VtoLookPieceInput[], gates: VtoOutfitGates): VtoLookComposition {
  const bounded = input.slice(0, VTO_LOOK_MAX_PIECES);
  const truncated = input.length - bounded.length;
  const outcomes = new Map<string, VtoLookPieceOutcome>();
  let selection: VtoOutfitSelection = EMPTY_VTO_OUTFIT_SELECTION;

  for (const piece of placementOrder(bounded)) {
    const { slot } = pieceSlot(piece);
    const base = {
      pieceId: piece.pieceId,
      label: piece.label,
      slot,
      origin: piece.origin,
      garmentIdentity: null,
      visualized: false,
    };
    if (piece.missing) {
      outcomes.set(piece.pieceId, { ...base, status: 'missing', reason: 'gap' });
      continue;
    }
    if (!slot) {
      outcomes.set(piece.pieceId, { ...base, status: 'unsupported', reason: 'not_visualizable' });
      continue;
    }
    if (!piece.garment || piece.origin === 'none') {
      outcomes.set(piece.pieceId, { ...base, status: 'unresolved', reason: 'not_chosen' });
      continue;
    }
    const refusal = garmentRefusal(piece, slot, gates);
    if (refusal) {
      outcomes.set(piece.pieceId, { ...base, status: 'unresolved', reason: refusal });
      continue;
    }
    // Never displace: if this slot (or a conflicting one) is taken, the piece
    // stays advisory and says why.
    const occupied = slot === 'full_body'
      ? Boolean(selection.top || selection.bottom || selection.fullBody)
      : Boolean(selection.fullBody || (slot === 'top' ? selection.top : selection.bottom));
    if (occupied) {
      const sameSlotTaken = slot === 'top' ? Boolean(selection.top) : slot === 'bottom' ? Boolean(selection.bottom) : false;
      outcomes.set(piece.pieceId, {
        ...base,
        status: 'unsupported',
        reason: sameSlotTaken ? 'extra_layer' : 'slot_conflict',
      });
      continue;
    }
    const placed = placeVtoOutfitGarment(selection, piece.garment, gates);
    if (placed.ok === false) {
      outcomes.set(piece.pieceId, {
        ...base,
        status: 'unresolved',
        reason: placed.reason === 'inline_limit' ? 'inline_limit' : 'category_not_enabled',
      });
      continue;
    }
    selection = placed.selection;
    outcomes.set(piece.pieceId, {
      ...base,
      status: statusFor(piece),
      reason: null,
      garmentIdentity: vtoGarmentIdentity(piece.garment),
    });
  }

  const requestPlan = resolveVtoOutfitRequestPlan(selection, gates);
  const visualizable = requestPlan.kind === 'single' || requestPlan.kind === 'outfit';
  const sent = new Set<string>();
  if (requestPlan.kind === 'single') sent.add(vtoGarmentIdentity(requestPlan.garment));
  if (requestPlan.kind === 'outfit') {
    sent.add(vtoGarmentIdentity(requestPlan.top));
    sent.add(vtoGarmentIdentity(requestPlan.bottom));
  }

  // Report in the caller's order, not placement order.
  const pieces = bounded.map((piece) => {
    const outcome = outcomes.get(piece.pieceId)!;
    return { ...outcome, visualized: outcome.garmentIdentity !== null && sent.has(outcome.garmentIdentity) };
  });

  const everyPieceIsItself = pieces.every((p) => p.status === 'exact_product' || p.status === 'confirmed_owned');
  const label: VtoLookLabel = !visualizable
    ? 'styling_only'
    : everyPieceIsItself && pieces.every((p) => p.visualized) && truncated === 0
      ? 'exact'
      : 'reconstructed';

  return {
    version: VTO_LOOK_COMPOSITION_VERSION,
    selection: visualizable ? selection : EMPTY_VTO_OUTFIT_SELECTION,
    requestPlan,
    visualizable,
    label,
    pieces,
    selectionKey: visualizable ? selectionKeyOf(requestPlan) : '',
    truncated,
  };
}

function selectionKeyOf(plan: VtoOutfitRequestPlan): string {
  if (plan.kind === 'single') return `${plan.slot}=${vtoGarmentIdentity(plan.garment)}`;
  if (plan.kind === 'outfit') return `top=${vtoGarmentIdentity(plan.top)}|bottom=${vtoGarmentIdentity(plan.bottom)}`;
  return '';
}

/** Customer-visible words for statuses and labels. No fit, size or ownership
 *  claim beyond what the status itself establishes. */
export const VTO_LOOK_COPY = Object.freeze({
  labels: Object.freeze({
    exact: 'These exact pieces',
    reconstructed: 'Recreated with the pieces shown',
    styling_only: 'Styling idea (not visualized)',
  }),
  statuses: Object.freeze({
    exact_product: 'This item',
    confirmed_owned: 'From your Closet',
    owned_alternative: 'Similar piece from your Closet',
    similar_alternative: 'Similar item',
    missing: 'Missing from this look',
    unsupported: 'Styling only (not shown in the try-on)',
    unresolved: 'Not chosen yet',
  }),
  reconstructedNotice:
    'This look is recreated from similar pieces, so it will not match the original exactly. Try-on images are AI visualizations and do not show fit or size.',
  needsTop: 'Bottoms are tried on together with a top. Choose a top to visualize this look.',
});
