/**
 * VTO Evolution 2.0 -- outfit selection.
 *
 * The customer's chosen garments, by slot, and the one decision that turns a
 * selection into a request. Import-light and side-effect free so it can be
 * tested in isolation, like vtoStudio.ts.
 *
 * THE SERVER IS THE AUTHORITY. These rules MIRROR supabase/functions/
 * vto-generate/vtoOutfit.ts so the UI never offers a combination the server
 * would refuse -- they authorize nothing. In particular:
 *
 *   - a slot is DERIVED from the garment's category (resolveVtoGarmentSlot),
 *     never chosen by a screen, so trousers can never be placed as a top;
 *   - a full-body garment occupies every slot, so placing one replaces the
 *     upper and lower garments, and placing either of those replaces it --
 *     always reported back so the UI can say what changed;
 *   - bottom-only is NOT servable: a selection holding only a lower garment
 *     resolves to `needs_top`, and nothing here ever adds a top the customer
 *     did not choose;
 *   - at most one device-local (user-supplied) garment per outfit.
 *
 * A one-garment selection is sent through the ORIGINAL single-garment
 * contract, unchanged. Only a real upper + lower pair uses the outfit
 * contract, and only when both the build flag and the remote switch agree.
 */

import type { VtoGarmentInput, VtoGarmentSlot } from '../../types/vto';
import { resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vtoEligibility';

export interface VtoOutfitSelection {
  top: VtoGarmentInput | null;
  bottom: VtoGarmentInput | null;
  fullBody: VtoGarmentInput | null;
}

export const EMPTY_VTO_OUTFIT_SELECTION: VtoOutfitSelection = Object.freeze({
  top: null,
  bottom: null,
  fullBody: null,
});

export interface VtoOutfitGates {
  /** Build-time EXPO_PUBLIC_VTO_OUTFIT_ENABLED. */
  buildEnabled: boolean;
  /** Remote `outfit.enabled` (already false whenever generation is off). */
  remoteEnabled: boolean;
  /** Allowlist for the upper / full-body slot (the existing one). */
  supportedCategories: readonly string[];
  /** Allowlist for the lower slot of an outfit. */
  bottomCategories: readonly string[];
}

/** Whether the outfit experience exists at all for this build + row. */
export function isVtoOutfitAvailable(gates: VtoOutfitGates): boolean {
  return gates.buildEnabled === true && gates.remoteEnabled === true;
}

export type VtoOutfitPlaceRefusal = 'outfit_unavailable' | 'unsupported_category' | 'inline_limit';

export type VtoOutfitPlaceOutcome =
  | {
    ok: true;
    selection: VtoOutfitSelection;
    slot: VtoGarmentSlot;
    /** Garments this placement removed, so the UI can say so. */
    replaced: VtoGarmentInput[];
  }
  | { ok: false; reason: VtoOutfitPlaceRefusal };

function slotKey(slot: VtoGarmentSlot): keyof VtoOutfitSelection {
  return slot === 'full_body' ? 'fullBody' : slot;
}

/** The slot a garment would occupy, or null when no outfit slot accepts it. */
export function deriveVtoOutfitSlot(garment: VtoGarmentInput, gates: VtoOutfitGates): VtoGarmentSlot | null {
  const canonical = toCanonicalVtoCategory(garment.category);
  const slot = resolveVtoGarmentSlot(canonical);
  if (!slot) return null;
  const allowlist = slot === 'bottom' ? gates.bottomCategories : gates.supportedCategories;
  return allowlist.includes(canonical) ? slot : null;
}

function isInline(garment: VtoGarmentInput | null): boolean {
  return garment?.source?.type === 'user_supplied_garment';
}

/** Stable identity of one garment: its source reference, never its media. */
export function vtoGarmentIdentity(garment: VtoGarmentInput): string {
  const source = garment.source;
  if (source?.type === 'closet_item') return `closet_item:${source.closetItemId}`;
  if (source?.type === 'user_supplied_garment') return `user_supplied:${source.contentHash}`;
  return `commerce:${garment.productRef}`;
}

export function placeVtoOutfitGarment(
  selection: VtoOutfitSelection,
  garment: VtoGarmentInput,
  gates: VtoOutfitGates,
): VtoOutfitPlaceOutcome {
  const slot = deriveVtoOutfitSlot(garment, gates);
  if (!slot) return { ok: false, reason: 'unsupported_category' };
  // Without the outfit switches the selection is single-garment: whatever is
  // placed replaces everything, which is exactly today's behaviour.
  if (!isVtoOutfitAvailable(gates)) {
    if (slot === 'bottom') return { ok: false, reason: 'outfit_unavailable' };
    const replaced = [selection.top, selection.bottom, selection.fullBody]
      .filter((g): g is VtoGarmentInput => Boolean(g) && vtoGarmentIdentity(g!) !== vtoGarmentIdentity(garment));
    return { ok: true, slot, replaced, selection: { ...EMPTY_VTO_OUTFIT_SELECTION, [slotKey(slot)]: garment } };
  }

  const next: VtoOutfitSelection = { ...selection };
  const replaced: VtoGarmentInput[] = [];
  const evict = (key: keyof VtoOutfitSelection) => {
    const existing = next[key];
    if (existing && vtoGarmentIdentity(existing) !== vtoGarmentIdentity(garment)) replaced.push(existing);
    next[key] = null;
  };
  if (slot === 'full_body') {
    evict('top');
    evict('bottom');
    evict('fullBody');
  } else {
    evict('fullBody');
    evict(slotKey(slot));
  }
  next[slotKey(slot)] = garment;

  // The other occupied slot may already hold the one device-local garment.
  const others = [next.top, next.bottom, next.fullBody].filter((g) => g && g !== garment);
  if (isInline(garment) && others.some(isInline)) return { ok: false, reason: 'inline_limit' };

  return { ok: true, slot, replaced, selection: next };
}

export function removeVtoOutfitGarment(
  selection: VtoOutfitSelection,
  slot: VtoGarmentSlot,
): VtoOutfitSelection {
  return { ...selection, [slotKey(slot)]: null };
}

/** Drop any garment whose identity is no longer valid (e.g. a deleted Closet
 *  item). Returns the same object when nothing changed. */
export function pruneVtoOutfitSelection(
  selection: VtoOutfitSelection,
  isStillValid: (garment: VtoGarmentInput) => boolean,
): VtoOutfitSelection {
  let changed = false;
  const keep = (g: VtoGarmentInput | null) => {
    if (g && !isStillValid(g)) {
      changed = true;
      return null;
    }
    return g;
  };
  const next = { top: keep(selection.top), bottom: keep(selection.bottom), fullBody: keep(selection.fullBody) };
  return changed ? next : selection;
}

export type VtoOutfitRequestPlan =
  | { kind: 'single'; garment: VtoGarmentInput; slot: VtoGarmentSlot }
  | { kind: 'outfit'; top: VtoGarmentInput; bottom: VtoGarmentInput }
  | { kind: 'empty' }
  /** A lower garment alone: the customer must choose a top. Never faked. */
  | { kind: 'needs_top'; bottom: VtoGarmentInput }
  | { kind: 'unavailable' };

export function resolveVtoOutfitRequestPlan(
  selection: VtoOutfitSelection,
  gates: VtoOutfitGates,
): VtoOutfitRequestPlan {
  if (selection.fullBody) return { kind: 'single', garment: selection.fullBody, slot: 'full_body' };
  if (selection.top && selection.bottom) {
    return isVtoOutfitAvailable(gates)
      ? { kind: 'outfit', top: selection.top, bottom: selection.bottom }
      : { kind: 'unavailable' };
  }
  if (selection.top) return { kind: 'single', garment: selection.top, slot: 'top' };
  if (selection.bottom) return { kind: 'needs_top', bottom: selection.bottom };
  return { kind: 'empty' };
}

/** Order-insensitive identity of a whole selection, used to bind a result to
 *  the exact garments that produced it and to detect a stale result. */
export function vtoOutfitSelectionKey(selection: VtoOutfitSelection): string {
  const parts: string[] = [];
  if (selection.top) parts.push(`top=${vtoGarmentIdentity(selection.top)}`);
  if (selection.fullBody) parts.push(`full_body=${vtoGarmentIdentity(selection.fullBody)}`);
  if (selection.bottom) parts.push(`bottom=${vtoGarmentIdentity(selection.bottom)}`);
  return parts.join('|');
}

export function selectionFromSingleGarment(
  garment: VtoGarmentInput,
  gates: VtoOutfitGates,
): VtoOutfitSelection {
  const placed = placeVtoOutfitGarment(EMPTY_VTO_OUTFIT_SELECTION, garment, gates);
  return placed.ok ? placed.selection : EMPTY_VTO_OUTFIT_SELECTION;
}

/** Every customer-visible word of outfit selection. No fit or size claim. */
export const VTO_OUTFIT_COPY = Object.freeze({
  trayTitle: 'Your outfit',
  slotLabels: Object.freeze({ top: 'Top', bottom: 'Bottom', full_body: 'One-piece' }),
  emptySlot: Object.freeze({ top: 'Add a top', bottom: 'Add a bottom', full_body: 'Add a one-piece' }),
  remove: 'Remove',
  replace: 'Replace',
  needsTop: 'Add a top to try this bottom on. Bottoms are tried on together with a top.',
  replacedFullBody: 'A one-piece replaces the top and bottom you had selected.',
  replacedByPiece: 'This replaces the one-piece you had selected.',
  inlineLimit: 'Only one photo-sourced piece can be tried on at a time.',
  bottomUnavailable: 'That piece cannot be tried on right now. Its photo may still be syncing.',
  generateOutfit: 'Try on this outfit',
  aiNotice: 'An AI visualization of how these pieces could look together. It does not show fit or size.',
});
