// VTO Evolution 2.1 -- Elise result-aware styling (metadata only) and the
// Studio's 2.1 entry-action readiness.
//
// RESULT-AWARE STYLING
// Elise can talk about a finished try-on look without ever seeing it. The
// projection below carries what the look IS (which slots, whether each piece
// is the customer's own, a product they are considering, or their own garment
// photo, and the brand where one exists) and that it is an AI visualization.
// It never carries the generated image, the person photo, a media URI, a
// product link, a Closet row id or a request id. There is no second-model
// ingestion of the generated image, silent or otherwise.
//
// The draft is customer-visible text the customer sends (or edits, or
// discards) themselves. It states the grounding distinctions explicitly and
// asks Elise not to judge fit or size, which a visualization cannot show.
//
// ENTRY READINESS
// An operator switch alone must never surface an action that leads nowhere.
// Each 2.1 entry is offered only when its control is on AND its journey is
// mounted in this build. `VTO_21_JOURNEYS_MOUNTED` is the single source of
// truth and is false for every journey whose customer surface has not landed.

import type { VtoExperienceControls } from './vtoFeatureControl';
import type { VtoStudioLook } from './vtoStudioSession';

export const VTO_LOOK_STYLING_CONTEXT_VERSION = 1;

export type VtoLookStylingPieceKind = 'owned' | 'considering' | 'own_photo';

export interface VtoLookStylingContext {
  version: typeof VTO_LOOK_STYLING_CONTEXT_VERSION;
  isAiVisualization: true;
  pieces: { slot: 'top' | 'bottom' | 'full_body'; kind: VtoLookStylingPieceKind; brand: string | null }[];
}

const KIND: Record<VtoStudioLook['garments'][number]['kind'], VtoLookStylingPieceKind> = {
  closet: 'owned',
  commerce: 'considering',
  user_supplied: 'own_photo',
};

/** Printable brand text only, bounded; anything else is dropped, not escaped. */
function safeBrand(value: string | null): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/<[^>]*>/g, ' ').replace(/[^\p{L}\p{N} &'.-]/gu, '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 40) : null;
}

export function buildVtoLookStylingContext(look: VtoStudioLook): VtoLookStylingContext {
  return {
    version: VTO_LOOK_STYLING_CONTEXT_VERSION,
    isAiVisualization: true,
    pieces: look.garments.slice(0, 3).map((g) => ({ slot: g.slot, kind: KIND[g.kind], brand: g.kind === 'commerce' ? safeBrand(g.brand) : null })),
  };
}

const SLOT_WORD: Record<'top' | 'bottom' | 'full_body', string> = { top: 'top', bottom: 'bottom', full_body: 'one-piece' };

function describe(piece: VtoLookStylingContext['pieces'][number]): string {
  const slot = SLOT_WORD[piece.slot];
  switch (piece.kind) {
    case 'owned':
      return `a ${slot} from my Closet`;
    case 'own_photo':
      return `a ${slot} from my own photo`;
    case 'considering':
      return piece.brand ? `a ${slot} I'm considering (${piece.brand})` : `a ${slot} I'm considering`;
  }
}

/** The customer-visible message. Nothing is sent until the customer sends it. */
export function buildVtoLookStylingDraft(context: VtoLookStylingContext): string {
  const parts = context.pieces.map(describe);
  const list = parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `How would you style this try-on look: ${list}? It's an AI visualization, so please don't judge fit or size from it.`;
}

// ── Entry readiness ─────────────────────────────────────────────────────────

export const VTO_21_ENTRY_ACTIONS = ['recreate_look', 'style_item', 'explore_wardrobe', 'compare_looks'] as const;
export type Vto21EntryAction = (typeof VTO_21_ENTRY_ACTIONS)[number];

/**
 * Whether the customer journey behind each entry is mounted in this build.
 * - compare_looks: the VTO 2.0 Studio compare section (mounted).
 * - recreate_look: MOUNTED. The Studio entry opens the Scanner; a multi-item
 *   result offers "Recreate this look" (VtoOutfitTransferEntry), tested by
 *   __tests__/vtoOutfitTransferJourney.test.js.
 * - style_item: MOUNTED. Each Studio look offers "Style with Elise", which
 *   seeds Elise's EMPTY composer with the metadata-only draft (in-memory,
 *   actor-bound, never sent) -- __tests__/vtoLookEliseStylingJourney.test.js.
 * - explore_wardrobe: needs the Wardrobe Gap sheet on a product surface --
 *   not landed.
 */
export const VTO_21_JOURNEYS_MOUNTED: Readonly<Record<Vto21EntryAction, boolean>> = Object.freeze({
  recreate_look: true,
  style_item: true,
  explore_wardrobe: false,
  compare_looks: true,
});

/**
 * VTO 2.1 journeys that live INSIDE Elise (not Studio entries). Same rule as
 * above: an operator switch alone never surfaces an action that leads nowhere.
 *
 * - style_with_wardrobe: MOUNTED. "Style with my wardrobe" on product surfaces
 *   opens a new Elise conversation bound to the product and pre-fills an
 *   editable request; the reply's Complete the Look metadata renders as the
 *   Wardrobe Gap block (control: wardrobeGap).
 * - replacement: MOUNTED. A validated replacement intent in Elise's reply
 *   renders as a before/after proposal for the active Studio look
 *   (control: garmentReplacement).
 */
export type Vto21EliseJourney = 'style_with_wardrobe' | 'replacement';

export const VTO_21_ELISE_JOURNEYS_MOUNTED: Readonly<Record<Vto21EliseJourney, boolean>> = Object.freeze({
  style_with_wardrobe: true,
  replacement: true,
});

const ELISE_CONTROL: Record<Vto21EliseJourney, keyof VtoExperienceControls> = {
  style_with_wardrobe: 'wardrobeGap',
  replacement: 'garmentReplacement',
};

/** Whether an Elise-side 2.1 journey may surface: mounted AND its control on. */
export function isVto21EliseJourneyEnabled(
  journey: Vto21EliseJourney,
  experiences: VtoExperienceControls | null | undefined,
  mounted: Readonly<Record<Vto21EliseJourney, boolean>> = VTO_21_ELISE_JOURNEYS_MOUNTED,
): boolean {
  return mounted[journey] === true && experiences?.[ELISE_CONTROL[journey]] === true;
}

const CONTROL: Record<Vto21EntryAction, keyof VtoExperienceControls | null> = {
  recreate_look: 'outfitTransfer',
  style_item: 'resultAwareStyling',
  explore_wardrobe: 'wardrobeGap',
  // Compare is VTO 2.0 and rides on the outfit gates themselves.
  compare_looks: null,
};

export function resolveVto21EntryActions(input: {
  outfitAvailable: boolean;
  experiences: VtoExperienceControls;
  looksInSession: number;
  mounted?: Readonly<Record<Vto21EntryAction, boolean>>;
}): Vto21EntryAction[] {
  if (!input.outfitAvailable) return [];
  const mounted = input.mounted ?? VTO_21_JOURNEYS_MOUNTED;
  return VTO_21_ENTRY_ACTIONS.filter((action) => {
    if (!mounted[action]) return false;
    const control = CONTROL[action];
    if (control && input.experiences[control] !== true) return false;
    // Compare and style need a look to act on.
    if ((action === 'compare_looks' || action === 'style_item') && input.looksInSession < 1) return false;
    return true;
  });
}

/** What happens after the tap, for the accessibility hint and the line under it. */
export const VTO_21_ENTRY_HINTS = Object.freeze({
  recreate_look: 'Scan a photo of an outfit. When the result shows more than one piece, choose Recreate this look.',
  style_item: 'Opens Elise with a message about this look that you can edit before sending.',
  explore_wardrobe: 'Shows looks that pair a product with pieces you already own.',
  compare_looks: 'Compare the looks you tried on in this session.',
});

export const VTO_21_ENTRY_COPY = Object.freeze({
  recreate_look: 'Recreate a look',
  style_item: 'Style this look with Elise',
  explore_wardrobe: 'Explore my wardrobe',
  compare_looks: 'Compare looks',
});
