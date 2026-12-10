// VTO 2.1 -- Wardrobe Gap inside Elise (pure).
//
// Elise answered "Show me how I could style this with clothing I already own"
// for ONE product. The server's existing Complete the Look authority put its
// structured answer in `adviceMetadata.completeTheLook`. This module:
//
//   1. builds the app-owned chat block from that metadata and the product
//      anchor (`buildEliseWardrobeGapBlock`), persisting only data that is
//      re-validated every time it is read;
//   2. reads the block back strictly (`parseEliseWardrobeGapBlock`): any
//      malformed field rejects the block, which then renders nothing;
//   3. turns the server's owned references into Closet lookups
//      (`closetServerIdFromCandidate`) -- only `closet:<uuid>` can be one;
//   4. classifies every piece of every look truthfully
//      (`presentEliseWardrobeGapLook`) and decides when the Closet growth
//      prompt is relevant (`wardrobeGapNeedsClosetGrowth`).
//
// It decides nothing about ownership: a reference is "owned" only when the
// caller's actor-scoped Closet resolver returned a Closet garment for it. It
// generates nothing, reserves nothing and calls nothing.

import type { VtoGarmentInput } from '../../types/vto';
import { buildVtoGarmentFromCommerceRecord } from './vtoCommerceGarment';
import type { VtoLookPieceOutcome } from './vtoLookComposition';
import {
  parseCompleteTheLookMetadata,
  type VtoCompleteTheLookLook,
  type VtoWardrobeGapCandidate,
} from './vtoWardrobeGap';

export const ELISE_WARDROBE_GAP_BLOCK_TYPE = 'vto_wardrobe_gap';
export const ELISE_WARDROBE_GAP_BLOCK_VERSION = 1;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCK_KEYS = ['type', 'version', 'anchor', 'completeTheLook'];
const ANCHOR_KEYS = ['productRef', 'title', 'category', 'brand', 'retailerName', 'imageUrl', 'productUrl'];

/** The product the conversation was about, as persisted in the block. */
export interface EliseWardrobeGapAnchorSnapshot {
  productRef: string;
  title: string;
  category: string;
  brand: string | null;
  retailerName: string | null;
  imageUrl: string;
  productUrl: string | null;
}

export interface EliseWardrobeGapBlock {
  type: typeof ELISE_WARDROBE_GAP_BLOCK_TYPE;
  version: typeof ELISE_WARDROBE_GAP_BLOCK_VERSION;
  anchor: EliseWardrobeGapAnchorSnapshot;
  /** The server's metadata, re-serialized from the STRICT parse only. */
  completeTheLook: { contractVersion: 'elise_complete_the_look_v1'; looks: VtoCompleteTheLookLook[] };
}

export interface ParsedEliseWardrobeGapBlock {
  /** Re-derived through the ONE commerce authority; null -> render nothing. */
  purchase: VtoGarmentInput;
  anchor: EliseWardrobeGapAnchorSnapshot;
  looks: VtoCompleteTheLookLook[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function str(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function nullableStr(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  const s = str(value, max);
  return s ?? undefined;
}

function parseAnchor(raw: unknown): EliseWardrobeGapAnchorSnapshot | null {
  if (!isRecord(raw)) return null;
  if (Object.keys(raw).some((key) => !ANCHOR_KEYS.includes(key))) return null;
  const productRef = str(raw.productRef, 200);
  const title = str(raw.title, 120);
  const category = str(raw.category, 80);
  const brand = nullableStr(raw.brand, 80);
  const retailerName = nullableStr(raw.retailerName, 80);
  const productUrl = nullableStr(raw.productUrl, 2000);
  if (!productRef || !title || !category) return null;
  if (brand === undefined || retailerName === undefined || productUrl === undefined) return null;
  if (typeof raw.imageUrl !== 'string') return null;
  return { productRef, title, category, brand, retailerName, imageUrl: raw.imageUrl, productUrl };
}

/** Re-derive the purchase garment through the existing commerce authority. */
function purchaseFromAnchor(anchor: EliseWardrobeGapAnchorSnapshot): VtoGarmentInput | null {
  const garment = buildVtoGarmentFromCommerceRecord({
    id: anchor.productRef,
    imageUrl: anchor.imageUrl,
    productUrl: anchor.productUrl ?? undefined,
    category: anchor.category,
    brand: anchor.brand ?? undefined,
    retailer: anchor.retailerName ?? undefined,
  });
  // Must still be a commerce product, never an owned or device-local garment.
  if (!garment || garment.source || !garment.commerceSource) return null;
  // The stored URLs must be exactly what the authority accepts today: a
  // tampered or no-longer-safe image or product link rejects the block.
  if (garment.imageUrl !== anchor.imageUrl) return null;
  if ((garment.productUrl ?? null) !== anchor.productUrl) return null;
  return garment;
}

/**
 * Builds the block for one Elise reply, or null when there is nothing honest
 * to show: no anchor, or metadata that does not parse to at least one look.
 */
export function buildEliseWardrobeGapBlock(input: {
  anchor: EliseWardrobeGapAnchorSnapshot | null;
  adviceMetadata: unknown;
}): EliseWardrobeGapBlock | null {
  if (!input.anchor || !isRecord(input.adviceMetadata)) return null;
  const anchor = parseAnchor(input.anchor);
  if (!anchor || !purchaseFromAnchor(anchor)) return null;
  const looks = parseCompleteTheLookMetadata(input.adviceMetadata.completeTheLook);
  if (looks.length === 0) return null;
  return {
    type: ELISE_WARDROBE_GAP_BLOCK_TYPE,
    version: ELISE_WARDROBE_GAP_BLOCK_VERSION,
    anchor,
    completeTheLook: { contractVersion: 'elise_complete_the_look_v1', looks },
  };
}

/** Strict read of a stored block. Anything off -> null (render nothing). */
export function parseEliseWardrobeGapBlock(raw: unknown): ParsedEliseWardrobeGapBlock | null {
  if (!isRecord(raw)) return null;
  if (Object.keys(raw).some((key) => !BLOCK_KEYS.includes(key))) return null;
  if (raw.type !== ELISE_WARDROBE_GAP_BLOCK_TYPE || raw.version !== ELISE_WARDROBE_GAP_BLOCK_VERSION) return null;
  const anchor = parseAnchor(raw.anchor);
  if (!anchor) return null;
  const purchase = purchaseFromAnchor(anchor);
  if (!purchase) return null;
  const looks = parseCompleteTheLookMetadata(raw.completeTheLook);
  if (looks.length === 0) return null;
  return { purchase, anchor, looks };
}

/**
 * The Closet server id an owned reference names, or null. Only the server's
 * canonical Closet form (`closet:<uuid>`) can name a Closet garment; a
 * Dressing Room reference, a focus reference or anything else is unresolved.
 */
export function closetServerIdFromCandidate(candidateId: string): string | null {
  // The server's canonical form is lower-case `closet:`; nothing else is accepted.
  const match = /^closet:([0-9a-fA-F-]{36})$/.exec(candidateId);
  return match && UUID.test(match[1]) ? match[1].toLowerCase() : null;
}

/** Every Closet server id the block's looks reference, de-duplicated. */
export function wardrobeGapClosetServerIds(looks: readonly VtoCompleteTheLookLook[]): string[] {
  const ids = new Set<string>();
  for (const look of looks) {
    for (const item of look.ownedItems) {
      const id = closetServerIdFromCandidate(item.candidateId);
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

export type EliseWardrobeGapPieceKind =
  | 'prospective_purchase'
  | 'verified_owned'
  | 'similar_alternative'
  | 'missing'
  | 'styling_only';

export interface EliseWardrobeGapPiece {
  pieceId: string;
  kind: EliseWardrobeGapPieceKind;
  /** Part of the try-on if this look is tried on. */
  vtoEligible: boolean;
  /** For missing pieces: may the copy say the Closet lacks it? */
  missingIsExhaustive: boolean;
}

export interface EliseWardrobeGapLookView {
  lookId: string;
  occasion: VtoWardrobeGapCandidate['occasion'];
  pieces: EliseWardrobeGapPiece[];
  /** Server references that did not resolve to a Closet garment now. */
  unresolvedOwnedRefs: number;
  ownedCount: number;
  visualizable: boolean;
}

// Ownership and try-on eligibility are labelled INDEPENDENTLY: a verified
// Closet piece that is not part of the try-on (an extra layer, a shoe) is
// still "From your Closet", with "Not shown in try-on" beside it.
function pieceKind(outcome: VtoLookPieceOutcome): EliseWardrobeGapPieceKind {
  // The candidate builder adds an `owned` piece ONLY for a garment the
  // actor-scoped Closet resolver returned; `anchor` is the product itself.
  if (outcome.origin === 'owned') return 'verified_owned';
  if (outcome.origin === 'anchor') return 'prospective_purchase';
  switch (outcome.status) {
    case 'exact_product':
      return 'prospective_purchase';
    case 'confirmed_owned':
      return 'verified_owned';
    case 'owned_alternative':
    case 'similar_alternative':
      return 'similar_alternative';
    case 'missing':
    case 'unresolved':
      return 'missing';
    default:
      return 'styling_only';
  }
}

/** The truthful per-piece view of one candidate look. */
export function presentEliseWardrobeGapLook(candidate: VtoWardrobeGapCandidate): EliseWardrobeGapLookView {
  const pieces = candidate.composition.pieces.map((outcome) => {
    const kind = pieceKind(outcome);
    return {
      pieceId: outcome.pieceId,
      kind,
      vtoEligible: outcome.visualized === true,
      missingIsExhaustive: kind === 'missing' && candidate.missingEvidenceIsExhaustive,
    };
  });
  return {
    lookId: candidate.lookId,
    occasion: candidate.occasion,
    pieces,
    unresolvedOwnedRefs: candidate.unresolvedOwnedRefs,
    ownedCount: candidate.ownedClosetItemIds.length,
    visualizable: candidate.composition.visualizable,
  };
}

/**
 * Whether the Closet growth prompt belongs under this answer: no look uses a
 * verified owned piece, or some look still has a missing or unresolved piece.
 * A Closet that already fills every look gets no prompt.
 */
export function wardrobeGapNeedsClosetGrowth(views: readonly EliseWardrobeGapLookView[]): 'empty' | 'partial' | null {
  if (views.length === 0) return 'empty';
  if (views.every((view) => view.ownedCount === 0)) return 'empty';
  const gaps = views.some(
    (view) => view.unresolvedOwnedRefs > 0 || view.pieces.some((piece) => piece.kind === 'missing'),
  );
  return gaps ? 'partial' : null;
}

export const ELISE_WARDROBE_GAP_COPY = Object.freeze({
  title: 'Styled with your wardrobe',
  kinds: Object.freeze({
    prospective_purchase: 'Item you are considering',
    verified_owned: 'From your Closet',
    similar_alternative: 'Similar alternative',
    missing: 'Missing piece',
    styling_only: 'Styling only',
  }),
  missingScoped: 'Not found among your Closet pieces',
  missingExhaustive: 'Not in your digital Closet',
  vtoEligible: 'Included in try-on',
  notVisualized: 'Not shown in try-on',
  // Truthful for every unresolved case: a room-shared piece (never owned), a
  // removed Closet piece, or one not yet synced. It never implies prior ownership.
  unresolved: 'A suggested piece is not in your Closet.',
  closetUpdated:
    'You added clothing to your Closet after Elise made these looks. The looks stay as Elise suggested them. Ask Elise again to include your new pieces.',
  noOwnedMatch: "I couldn't find a matching item in your digital Closet. If you already own something similar, you can add it.",
  selectLook: 'Choose this look',
  selectedLook: 'Selected',
  tryThisLook: 'Try on this look',
  notVisualizable: 'Styling idea only. This look cannot be tried on yet.',
  disclaimer: 'Suggestions use your digital Closet and this item only. Try-on images are AI visualizations and do not show fit or size.',
  askAgain: 'Ask Elise again with my updated Closet',
  askAgainHint: 'Adds the request to your message box. Nothing is sent until you tap send.',
});
