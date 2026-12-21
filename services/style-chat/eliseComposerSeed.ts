// Elise composer seed -- one-shot, in-memory, actor-bound text that a K Scan
// surface (today: a Try-On Studio look, VTO 2.1) places in Elise's composer.
//
// WHAT IT IS NOT. It is not a deep link and not a route parameter: nothing an
// external URL carries can reach it. It is not the Style Chat handoff context
// (services/style-chat/styleChatHandoffContext.ts), which becomes active
// context sent to the server; a seed is only composer text. It never sends:
// the chat screen places it in an EMPTY composer, where the customer can edit,
// send or discard it.
//
// Bounded: one pending seed at a time, plain printable text only, at most
// ELISE_COMPOSER_SEED_MAX_CHARS, consumed once, discarded after
// ELISE_COMPOSER_SEED_TTL_MS, and only ever handed to the actor that set it.

import type { StyleChatHandoffContext } from './styleChatHandoffContext';

export const ELISE_COMPOSER_SEED_MAX_CHARS = 500;
export const ELISE_COMPOSER_SEED_TTL_MS = 2 * 60 * 1000;

export type EliseComposerSeedSource = 'vto_look' | 'scan_context';

interface PendingSeed {
  actorKey: string;
  text: string;
  source: EliseComposerSeedSource;
  createdAtMs: number;
  scan?: StyleChatHandoffContext;
}

let pending: PendingSeed | null = null;

function sanitize(text: string): string {
  // Printable text only: control characters become spaces, whitespace collapses.
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ELISE_COMPOSER_SEED_MAX_CHARS);
}

export function seedEliseComposer(input: { actorKey: string | null; text: string; source: EliseComposerSeedSource; scan?: StyleChatHandoffContext }, nowMs = Date.now()): boolean {
  if (!input.actorKey || typeof input.text !== 'string') return false;
  const text = sanitize(input.text);
  if (!text) return false;
  pending = { actorKey: input.actorKey, text, source: input.source, scan: input.source==='scan_context' ? input.scan : undefined, createdAtMs: nowMs };
  return true;
}

function live(actorKey: string | null, nowMs: number): PendingSeed | null {
  if (!pending) return null;
  if (nowMs - pending.createdAtMs > ELISE_COMPOSER_SEED_TTL_MS) {
    pending = null;
    return null;
  }
  return actorKey && pending.actorKey === actorKey ? pending : null;
}

/** Whether a seed is waiting for this actor (does not consume it). */
export function hasEliseComposerSeed(actorKey: string | null, nowMs = Date.now()): boolean {
  return live(actorKey, nowMs) !== null;
}

/** Takes the seed for this actor, once. Any other actor gets null and the seed is dropped. */
export function takeEliseComposerSeed(actorKey: string | null, nowMs = Date.now(), consumeScan?: (context:StyleChatHandoffContext)=>void): string | null {
  const seed = live(actorKey, nowMs);
  pending = null;
  if (seed?.scan) consumeScan?.(seed.scan);
  return seed ? seed.text : null;
}

/** Actor-boundary / sign-out release. */
export function clearEliseComposerSeed(): void {
  pending = null;
}
