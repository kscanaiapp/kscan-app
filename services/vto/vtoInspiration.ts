// VTO Evolution 2.1 -- Outfit Transfer: inspiration pieces and their candidates.
//
// INPUT AUTHORITY. An inspiration photo is identified by the EXISTING Scanner
// (detect_items, `services/scannerIdentificationV2.ts`), whose image path runs
// the shared on-device privacy boundary first (`prepareScannerImageForDispatch`:
// face masking, plate handling, metadata stripping, verified output, fail
// closed). This module only ever receives the Scanner's validated detection
// candidates -- category, subtype and bounds -- never the photo, never a crop,
// never anything about the person in it. Nothing here starts a try-on.
//
// THE PERSON IN THE INSPIRATION PHOTO IS NOT TRANSFERRED. A piece carries no
// garment of its own. The only garments that can stand in for a piece are the
// customer's own Closet items and verified commerce products, so no pixel of
// the inspiration image can reach the try-on request, and the try-on still
// uses the customer's own photo.
//
// RESOLUTION ORDER (directive §8). For each piece: Closet items first, then
// verified commerce products, each ranked deterministically; the ranked list is
// PRESENTED and the customer chooses. Nothing is chosen for them: a piece with
// no choice stays "Not chosen yet", and an alternative is never presented as
// the observed garment.
//
// Similarity here is a transparent, explainable ordering (same VTO category,
// then shared descriptive words), not a score. Visual similarity search for
// commerce stays with the server's existing retrieval authority; this module
// does not compute embeddings and does not claim a percentage match.

import type { VtoGarmentInput } from '../../types/vto';
import { resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vtoEligibility';
import { VTO_LOOK_MAX_PIECES, type VtoLookPieceIdentity, type VtoLookPieceInput } from './vtoLookComposition';
import { vtoGarmentIdentity } from './vtoOutfitSelection';

/** The fields of a Scanner detection candidate this module reads. */
export interface VtoInspirationDetection {
  candidateId: string;
  category: string;
  subtype?: string;
  bounds?: { x: number; y: number; width: number; height: number };
}

/** Options shown per piece. Bounded so a large Closet cannot flood a sheet. */
export const VTO_INSPIRATION_MAX_OPTIONS = 6;

export type VtoPieceOptionOrigin = 'owned' | 'commerce';

/**
 * Why an option is offered. Closed codes only -- the UI maps them to copy, so
 * no model prose and no fabricated percentage can appear beside an option.
 */
export type VtoPieceMatchReason = 'same_category' | 'same_slot' | 'shared_descriptor' | 'verified_exact_product';

export interface VtoPieceOption {
  garment: VtoGarmentInput;
  origin: VtoPieceOptionOrigin;
  identity: VtoLookPieceIdentity;
  reasons: VtoPieceMatchReason[];
}

/** A commerce product supplied by an existing verified commerce authority. */
export interface VtoVerifiedCommerceCandidate {
  garment: VtoGarmentInput;
  /**
   * 'exact' only when the upstream authority established that this IS the
   * observed product; otherwise 'similar'. This module never upgrades it.
   */
  match: 'exact' | 'similar';
}

const STOPWORDS = new Set(['a', 'an', 'and', 'the', 'with', 'of', 'in', 'for', 'item', 'garment', 'piece']);

function descriptorTokens(value: string | null | undefined): Set<string> {
  const tokens = new Set<string>();
  for (const word of String(value ?? '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length >= 3 && !STOPWORDS.has(word)) tokens.add(word);
  }
  return tokens;
}

function pieceLabel(detection: VtoInspirationDetection): string {
  const subtype = typeof detection.subtype === 'string' ? detection.subtype.trim() : '';
  return (subtype || detection.category.trim()).slice(0, 60);
}

/**
 * Scanner detections -> look pieces. Every piece starts with NO garment.
 * Order is top-to-bottom in the photo when bounds exist (how a person reads an
 * outfit), else the Scanner's own order; duplicates by candidateId are dropped;
 * at most VTO_LOOK_MAX_PIECES pieces are returned.
 */
export function inspirationPiecesFromDetections(detections: readonly VtoInspirationDetection[]): VtoLookPieceInput[] {
  const seen = new Set<string>();
  const valid = detections
    .map((detection, index) => ({ detection, index }))
    .filter(({ detection }) => {
      if (!detection || typeof detection.candidateId !== 'string' || typeof detection.category !== 'string') return false;
      if (!detection.candidateId.trim() || !detection.category.trim() || seen.has(detection.candidateId)) return false;
      seen.add(detection.candidateId);
      return true;
    });
  const top = (d: VtoInspirationDetection) => (d.bounds && Number.isFinite(d.bounds.y) ? d.bounds.y : Number.POSITIVE_INFINITY);
  valid.sort((a, b) => top(a.detection) - top(b.detection) || a.index - b.index);
  return valid.slice(0, VTO_LOOK_MAX_PIECES).map(({ detection }) => ({
    pieceId: detection.candidateId,
    category: detection.category,
    label: pieceLabel(detection),
    garment: null,
    origin: 'none',
    identity: 'alternative',
  }));
}

function rankOptions(piece: VtoLookPieceInput, options: VtoPieceOption[]): VtoPieceOption[] {
  const pieceCanonical = toCanonicalVtoCategory(piece.category);
  const pieceSlot = resolveVtoGarmentSlot(pieceCanonical);
  const pieceTokens = descriptorTokens(`${piece.label ?? ''} ${piece.category}`);
  const scored = options
    .map((option, index) => {
      const canonical = toCanonicalVtoCategory(option.garment.category);
      const sameCategory = canonical === pieceCanonical;
      const sameSlot = pieceSlot !== null && resolveVtoGarmentSlot(canonical) === pieceSlot;
      const optionTokens = descriptorTokens(`${option.garment.category} ${option.garment.brand ?? ''}`);
      const shared = [...optionTokens].filter((t) => pieceTokens.has(t)).length;
      const reasons: VtoPieceMatchReason[] = [...option.reasons];
      if (sameCategory) reasons.push('same_category');
      else if (sameSlot) reasons.push('same_slot');
      if (shared > 0) reasons.push('shared_descriptor');
      return { option: { ...option, reasons }, index, sameCategory, sameSlot, shared };
    })
    // An option that cannot occupy the piece's slot is not an alternative for it.
    .filter((entry) => entry.sameSlot);
  scored.sort((a, b) =>
    Number(b.option.identity === 'exact') - Number(a.option.identity === 'exact') ||
    Number(b.sameCategory) - Number(a.sameCategory) ||
    b.shared - a.shared ||
    a.index - b.index);
  return scored.map((entry) => entry.option);
}

/**
 * The ranked, bounded option list for one piece: Closet first, then verified
 * commerce. A piece that cannot be visualized (shoes, bags, jewellery,
 * unknown kinds) gets NO options -- it stays in the advisory description.
 *
 * Owned items are always ALTERNATIVES for an inspiration piece: a photo of
 * someone else's outfit cannot establish that the customer owns that exact
 * garment. Only the commerce authority can mark a product exact.
 */
export function rankInspirationPieceOptions(
  piece: VtoLookPieceInput,
  sources: { owned: readonly VtoGarmentInput[]; commerce: readonly VtoVerifiedCommerceCandidate[] },
): VtoPieceOption[] {
  if (resolveVtoGarmentSlot(toCanonicalVtoCategory(piece.category)) === null) return [];
  const owned = sources.owned
    .filter((garment) => garment?.source?.type === 'closet_item')
    .map((garment): VtoPieceOption => ({ garment, origin: 'owned', identity: 'alternative', reasons: [] }));
  const commerce = sources.commerce
    .filter((entry) => entry && entry.garment && !entry.garment.source && Boolean(entry.garment.commerceSource))
    .map((entry): VtoPieceOption => ({
      garment: entry.garment,
      origin: 'commerce',
      identity: entry.match === 'exact' ? 'exact' : 'alternative',
      reasons: entry.match === 'exact' ? ['verified_exact_product'] : [],
    }));
  const dedupe = (list: VtoPieceOption[]) => {
    const ids = new Set<string>();
    return list.filter((o) => {
      const id = vtoGarmentIdentity(o.garment);
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    });
  };
  // Closet before commerce is the order the customer sees, regardless of rank
  // inside each group: what they own comes first.
  return [...rankOptions(piece, dedupe(owned)), ...rankOptions(piece, dedupe(commerce))].slice(0, VTO_INSPIRATION_MAX_OPTIONS);
}

/**
 * The customer's choice for ONE piece. Every other piece is returned
 * untouched. `null` clears the choice. The option must be one that was
 * offered for that piece: a garment cannot be smuggled in from elsewhere.
 */
export function chooseInspirationPieceOption(
  pieces: readonly VtoLookPieceInput[],
  pieceId: string,
  option: VtoPieceOption | null,
  offered: readonly VtoPieceOption[],
): { ok: true; pieces: VtoLookPieceInput[] } | { ok: false; reason: 'unknown_piece' | 'not_offered' } {
  const index = pieces.findIndex((p) => p.pieceId === pieceId);
  if (index < 0) return { ok: false, reason: 'unknown_piece' };
  if (option) {
    const wanted = vtoGarmentIdentity(option.garment);
    const match = offered.find((o) => vtoGarmentIdentity(o.garment) === wanted && o.origin === option.origin);
    if (!match) return { ok: false, reason: 'not_offered' };
    option = match; // use the offered record, not the caller's copy
  }
  const next = pieces.slice();
  next[index] = option
    ? { ...pieces[index], garment: option.garment, origin: option.origin, identity: option.identity }
    : { ...pieces[index], garment: null, origin: 'none', identity: 'alternative' };
  return { ok: true, pieces: next };
}

export const VTO_INSPIRATION_COPY = Object.freeze({
  title: 'Recreate this look',
  intro: 'We found these pieces in the photo. Choose something you own or a similar item for each one you want to try on.',
  reasons: Object.freeze({
    same_category: 'Same kind of item',
    same_slot: 'Worn the same way',
    shared_descriptor: 'Similar description',
    verified_exact_product: 'Matched product',
  }),
  ownedGroup: 'From your Closet',
  commerceGroup: 'Similar items to shop',
  noOptions: 'Nothing similar found yet.',
  advisory: 'Shown as a styling note. It is not part of the try-on image.',
  privacy: 'Only the clothing in the photo is used. No one in the photo is added to your try-on.',
});
