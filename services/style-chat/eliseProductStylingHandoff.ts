// VTO 2.1 -- "Style with my wardrobe": a commerce product, bound to ONE new
// Elise conversation for ONE actor.
//
// THE PROBLEM IT SOLVES. The existing Style Chat handoff
// (styleChatHandoffContext.ts) is a single global slot with no actor, no
// conversation and no expiry: whichever conversation mounts next takes it.
// That is acceptable for an image the customer just scanned; it is not for a
// product anchor that decides what Elise styles. So this is a separate,
// narrower record:
//
//   prepare   (product surface)  -> pending, actor-bound, unbound, short TTL
//   bind      (Elise list)       -> pinned to the conversation it just created
//   claim     (that conversation)-> taken ONCE, only by that actor + session
//
// Anything else -- another actor, another conversation, an expired or
// already-claimed record, an unbound record -- yields nothing and drops it.
//
// WHAT IT CARRIES. Only what the EXISTING commerce authority already derived
// (services/vto/vtoCommerceGarment.ts): a product reference, title, category,
// brand, retailer name, and the scrubbed image/product URLs needed to render
// and try the product on later. The anchor that reaches the server is
// descriptive `commerce_product` evidence with NO URL; the server labels it
// 'discovered' and never owned.
//
// WHAT IT NEVER DOES. It sends nothing. Opening the action spends no request,
// no quota and no model call: it only pre-fills an editable request into an
// EMPTY composer (a draft always wins), which the customer may edit, send or
// discard.

import type { StyleChatHandoffContext } from './styleChatHandoffContext';
import { clearEliseComposerSeed } from './eliseComposerSeed';
import type { VtoGarmentInput } from '../../types/vto';

/** The fixed, editable request. Mirrors STYLE_WITH_MY_WARDROBE_PROMPT on the server. */
export const ELISE_STYLE_WITH_MY_WARDROBE_PROMPT = 'Show me how I could style this with clothing I already own.';

/** A pending, unclaimed product handoff lives at most this long. */
export const ELISE_PRODUCT_HANDOFF_TTL_MS = 5 * 60 * 1000;

export const ELISE_PRODUCT_ANCHOR_EVIDENCE_ID = 'product-anchor';

const MAX_TITLE = 120;
const MAX_FIELD = 80;
const MAX_REF = 200;

/** The product as the existing commerce authority described it. Display + re-derivation only. */
export interface EliseProductAnchor {
  scanMatch?: string;
  productRef: string;
  title: string;
  category: string;
  brand: string | null;
  retailerName: string | null;
  imageUrl: string;
  productUrl: string | null;
}

interface PendingHandoff {
  handoffId: string;
  actorKey: string;
  anchor: EliseProductAnchor;
  createdAtMs: number;
  boundSessionId: string | null;
}

let pending: PendingHandoff | null = null;
let counter = 0;

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

function isUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//');
}

/**
 * Narrows a garment the commerce authority built into an anchor. Returns null
 * for anything that is not a commerce product: an owned Closet garment, a
 * device-local photo, or a garment with no category or reference.
 */
export function toEliseProductAnchor(garment: VtoGarmentInput | null | undefined, title: unknown): EliseProductAnchor | null {
  if (!garment || garment.source) return null;
  const productRef = clean(garment.productRef, MAX_REF);
  const category = clean(garment.category, MAX_FIELD);
  // A commerce product has a retailer; the Wardrobe Gap engine requires one too.
  if (!productRef || !category || !clean(garment.commerceSource, MAX_FIELD)) return null;
  return {
    ...(garment.scanMatch ? {scanMatch: garment.scanMatch} : {}),
    productRef,
    title: clean(title, MAX_TITLE) ?? 'This item',
    category,
    brand: clean(garment.brand, MAX_FIELD),
    retailerName: clean(garment.commerceSource, MAX_FIELD),
    imageUrl: typeof garment.imageUrl === 'string' ? garment.imageUrl : '',
    productUrl: typeof garment.productUrl === 'string' && garment.productUrl ? garment.productUrl : null,
  };
}

function live(nowMs: number): PendingHandoff | null {
  if (!pending) return null;
  if (nowMs - pending.createdAtMs > ELISE_PRODUCT_HANDOFF_TTL_MS || nowMs < pending.createdAtMs) {
    pending = null;
    return null;
  }
  return pending;
}

/**
 * Product surface: records the anchor for this actor. Replaces any earlier
 * pending product handoff. Returns the opaque handoff id, or null.
 */
export function prepareEliseProductStylingHandoff(
  input: { actorKey: string | null; anchor: EliseProductAnchor | null },
  nowMs = Date.now(),
): string | null {
  if (!input.actorKey || !input.anchor) return null;
  counter += 1;
  const handoffId = `ph_${nowMs.toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  pending = { handoffId, actorKey: input.actorKey, anchor: input.anchor, createdAtMs: nowMs, boundSessionId: null };
  return handoffId;
}

/** Whether an unbound product handoff is waiting for this actor (does not consume). */
export function hasPendingEliseProductStylingHandoff(actorKey: string | null, nowMs = Date.now()): boolean {
  const record = live(nowMs);
  return Boolean(record && actorKey && record.actorKey === actorKey && record.boundSessionId === null);
}

/**
 * Elise list: pins the waiting handoff to the conversation it just created for
 * this actor. Only an unbound, live record of the same actor can be bound, and
 * only once.
 */
export function bindEliseProductStylingHandoff(
  input: { actorKey: string | null; sessionId: string },
  nowMs = Date.now(),
): boolean {
  const record = live(nowMs);
  if (!record || !input.actorKey || record.actorKey !== input.actorKey) return false;
  if (record.boundSessionId !== null || !input.sessionId) return false;
  record.boundSessionId = input.sessionId;
  return true;
}

/**
 * Conversation: takes the anchor ONCE, only for the actor and the exact
 * conversation it was bound to. Anything else gets null; a record that belongs
 * to another actor or another conversation is dropped, never handed over.
 */
export function claimEliseProductStylingHandoff(
  input: { actorKey: string | null; sessionId: string },
  nowMs = Date.now(),
): EliseProductAnchor | null {
  const record = live(nowMs);
  if (!record) return null;
  if (!input.actorKey || record.actorKey !== input.actorKey) {
    pending = null;
    return null;
  }
  if (record.boundSessionId === null) return null; // not yet bound: leave it for its own conversation
  if (record.boundSessionId !== input.sessionId) return null; // someone else's conversation: not ours
  pending = null;
  return record.anchor;
}

/** Actor boundary / sign-out: drop every actor-scoped pending Elise context. */
export function resetEliseVto21PendingContext(): void {
  pending = null;
  clearEliseComposerSeed();
}

/**
 * The anchor as Elise's active context: one `commerce_product` evidence entry,
 * focused. Descriptive only -- no URL and no image leave the device through it.
 * A URL-shaped reference is not sent as a product id.
 */
export function buildEliseProductAnchorContext(anchor: EliseProductAnchor): StyleChatHandoffContext {
  const productId = isUrl(anchor.productRef) ? null : anchor.productRef;
  return {
    source: 'commerce',
    category: anchor.category,
    ...(anchor.scanMatch ? {descriptors:['Selected scan listing: '+anchor.scanMatch]} : {}),
    visualCollection: {
      evidence: [
        {
          id: ELISE_PRODUCT_ANCHOR_EVIDENCE_ID,
          order: 1,
          source: 'upload',
          sourceType: 'commerce_product',
          title: anchor.title,
          category: anchor.category,
          brand: anchor.brand,
          commerce: {
            ...(productId ? { productId } : {}),
            ...(anchor.retailerName ? { retailerName: anchor.retailerName } : {}),
          },
        },
      ],
      focusEvidenceId: ELISE_PRODUCT_ANCHOR_EVIDENCE_ID,
    },
  };
}

/** True when an active context is a product anchor built by this module. */
export function isEliseProductAnchorContext(context: StyleChatHandoffContext | null | undefined): boolean {
  return context?.source === 'commerce'
    && context.visualCollection?.evidence?.length === 1
    && context.visualCollection.evidence[0]?.sourceType === 'commerce_product';
}

/** Test-only reset. */
export function __resetEliseProductStylingHandoffForTests(): void {
  pending = null;
  counter = 0;
}
