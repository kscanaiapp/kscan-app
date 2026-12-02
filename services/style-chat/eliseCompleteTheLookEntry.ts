/**
 * Build 42 — Elise Complete the Look entry (shared Android/iOS).
 *
 * The narrowest customer entry point for the server's Complete the Look
 * capability: one suggestion chip in an Elise conversation that was opened
 * from a Scanner result. Tapping it PRE-FILLS the composer with a fixed request;
 * nothing is sent until the customer taps send, so the customer stays in
 * control and no request, quota or model call is spent on a tap.
 *
 * No new storage, no new network path, no ownership or product claim: the
 * server answers through the existing stylechat-generate contract, and owned
 * pieces render through the existing Concierge evidence surface.
 *
 * Useful only when the server side is on as well:
 * ELISE_COMPLETE_THE_LOOK_V1_ENABLED + ELISE_MULTI_LOOK_V1_ENABLED +
 * ELISE_CONTEXT_NORMALIZATION_V1_ENABLED (the last one is what carries the
 * scanned item to the server as an anchor).
 */

/** The fixed request. Matched server-side by `isCompleteTheLookRequest`. */
export const COMPLETE_THE_LOOK_PROMPT = 'Complete the look';

/** Scanner handoff sources that carry one identified garment to anchor on. */
const ANCHOR_SOURCES = new Set(['camera', 'upload']);

export function shouldOfferCompleteTheLook(input: {
  enabled: boolean;
  handoffSource: string | null | undefined;
  hasUserMessage: boolean;
  composerText: string;
}): boolean {
  if (!input.enabled) return false;
  if (!input.handoffSource || !ANCHOR_SOURCES.has(input.handoffSource)) return false;
  // A suggestion for how to START the conversation. Once the customer has
  // asked something, or is typing, it gets out of the way.
  if (input.hasUserMessage) return false;
  return input.composerText.trim().length === 0;
}
