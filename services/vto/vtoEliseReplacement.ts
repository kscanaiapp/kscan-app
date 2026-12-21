// VTO 2.1 -- Intelligent Replacement through Elise (pure).
//
// Elise may SUGGEST one change to the customer's active Try-On Studio look.
// The server validated it; this module validates it again, independently, with
// the replacement engine's own strict parser (`parseVtoReplacementIntent`),
// and binds it to the Studio session it was made for. Planning, proposing and
// deciding stay with the EXISTING engine (vtoReplacement.ts); there is no
// second replacement engine here.
//
//   buildEliseVtoReplacementContext  -> request field: the look's SHAPE only
//   parseEliseVtoReplacementDelivery -> the reply's intent, or null
//   build/parseEliseVtoReplacementBlock -> the app-owned chat block
//
// Nothing here generates, saves, purchases or touches an entitlement.

import type { VtoStudioSession } from './vtoStudioSession';
import { VTO_STUDIO_SESSION_TTL_MS } from './vtoStudioSession';
import { parseVtoReplacementIntent, type VtoReplacementIntent } from './vtoReplacement';

export const ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION = 'elise_vto_replacement_context_v1';
export const ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION = 'elise_vto_replacement_intent_v1';
export const ELISE_VTO_REPLACEMENT_BLOCK_TYPE = 'vto_replacement_intent';
export const ELISE_VTO_REPLACEMENT_BLOCK_VERSION = 1;

export interface EliseVtoReplacementContextWire {
  contractVersion: typeof ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION;
  slots: Array<'top' | 'bottom' | 'full_body'>;
  hasOriginal: boolean;
}

export interface EliseVtoReplacementBlock {
  type: typeof ELISE_VTO_REPLACEMENT_BLOCK_TYPE;
  version: typeof ELISE_VTO_REPLACEMENT_BLOCK_VERSION;
  /** The Studio session the suggestion was made for. Opaque, device-local. */
  studioSessionId: string;
  intent: VtoReplacementIntent;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(record);
  return own.length === keys.length && own.every((key) => keys.includes(key));
}

/**
 * The SHAPE of this actor's live Studio look, or null when there is none to
 * change. Carries no garment, id, image or product.
 */
export function buildEliseVtoReplacementContext(
  session: VtoStudioSession | null | undefined,
  actorKey: string | null,
  nowMs = Date.now(),
): EliseVtoReplacementContextWire | null {
  if (!session || !actorKey || session.actorKey !== actorKey) return null;
  if (nowMs - session.lastActiveAtMs > VTO_STUDIO_SESSION_TTL_MS) return null;
  const { active, original } = session;
  const slots: EliseVtoReplacementContextWire['slots'] = active.fullBody
    ? ['full_body']
    : [...(active.top ? ['top' as const] : []), ...(active.bottom ? ['bottom' as const] : [])];
  if (slots.length === 0) return null;
  return {
    contractVersion: ELISE_VTO_REPLACEMENT_CONTEXT_CONTRACT_VERSION,
    slots,
    hasOriginal: Boolean(original.top || original.bottom || original.fullBody),
  };
}

/**
 * The client's own validation of the server's `vtoReplacementIntent`. Exactly
 * `{ contractVersion, intent }`, the known contract version, and an intent the
 * engine's strict parser accepts. Anything else -> null.
 */
export function parseEliseVtoReplacementDelivery(raw: unknown): VtoReplacementIntent | null {
  if (!isRecord(raw) || !exactKeys(raw, ['contractVersion', 'intent'])) return null;
  if (raw.contractVersion !== ELISE_VTO_REPLACEMENT_INTENT_CONTRACT_VERSION) return null;
  return parseVtoReplacementIntent(raw.intent);
}

export function buildEliseVtoReplacementBlock(input: {
  delivery: unknown;
  studioSessionId: string | null;
}): EliseVtoReplacementBlock | null {
  const intent = parseEliseVtoReplacementDelivery(input.delivery);
  if (!intent || !input.studioSessionId) return null;
  return {
    type: ELISE_VTO_REPLACEMENT_BLOCK_TYPE,
    version: ELISE_VTO_REPLACEMENT_BLOCK_VERSION,
    studioSessionId: input.studioSessionId,
    intent,
  };
}

export function parseEliseVtoReplacementBlock(raw: unknown): EliseVtoReplacementBlock | null {
  if (!isRecord(raw) || !exactKeys(raw, ['type', 'version', 'studioSessionId', 'intent'])) return null;
  if (raw.type !== ELISE_VTO_REPLACEMENT_BLOCK_TYPE || raw.version !== ELISE_VTO_REPLACEMENT_BLOCK_VERSION) return null;
  if (typeof raw.studioSessionId !== 'string' || !raw.studioSessionId || raw.studioSessionId.length > 80) return null;
  const intent = parseVtoReplacementIntent(raw.intent);
  if (!intent) return null;
  return { type: ELISE_VTO_REPLACEMENT_BLOCK_TYPE, version: ELISE_VTO_REPLACEMENT_BLOCK_VERSION, studioSessionId: raw.studioSessionId, intent };
}

export type EliseReplacementAvailability =
  | { ok: true; session: VtoStudioSession }
  | { ok: false; reason: 'no_studio' | 'other_session' };

/** Whether the suggestion still belongs to the actor's current Studio session. */
export function resolveEliseReplacementSession(
  block: EliseVtoReplacementBlock,
  session: VtoStudioSession | null | undefined,
  actorKey: string | null,
  nowMs = Date.now(),
): EliseReplacementAvailability {
  if (!session || !actorKey || session.actorKey !== actorKey) return { ok: false, reason: 'no_studio' };
  if (nowMs - session.lastActiveAtMs > VTO_STUDIO_SESSION_TTL_MS) return { ok: false, reason: 'no_studio' };
  if (session.sessionId !== block.studioSessionId) return { ok: false, reason: 'other_session' };
  return { ok: true, session };
}

export const ELISE_REPLACEMENT_COPY = Object.freeze({
  title: 'Suggested change',
  intro: 'Elise suggests a change to your try-on look. Nothing changes until you choose.',
  noStudio: 'Open the Try-On Studio to use this suggestion.',
  otherSession: 'This suggestion was for an earlier try-on session.',
  notApplicable: "This suggestion doesn't apply to your current look.",
  alreadyOriginal: 'Your look is already the original selection.',
  chooseSlot: 'Which piece would you like to change?',
  options: 'Pieces from your Closet',
  noOptions: 'No compatible piece in your digital Closet for this change.',
  refine: 'Pick a piece that fits this suggestion, or add one to your Closet.',
  original: 'Original piece',
  proposed: 'Replacement',
  unchanged: 'Stays the same',
  removed: 'Removed from the look',
  result: 'Resulting look',
  restrictionPrefix: 'Cannot be tried on as chosen:',
  restrictions: Object.freeze({
    slot_mismatch: 'that piece does not replace this part of the look',
    unsupported_category: 'that type of piece cannot be tried on yet',
    outfit_unavailable: 'two-piece try-on is not available right now',
    inline_limit: 'only one photo garment can be used at a time',
    needs_top: 'bottoms are tried on together with a top',
    same_garment: 'that is the piece already in the look',
  }),
  accepted: 'Your Studio look is updated. Nothing has been generated.',
  rejected: 'Kept your current look.',
  restoreAccepted: 'Back to your original selection. Nothing has been generated.',
  openStudio: 'Open Try-On Studio',
  restoreOriginal: 'Back to original selection',
});
