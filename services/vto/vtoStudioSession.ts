/**
 * VTO Evolution 2.0 -- Try-On Studio session: a bounded, actor-scoped outfit
 * workspace.
 *
 * PURE. Every function takes a session and returns a new one; nothing here
 * reads storage, touches the network, or imports the VTO transport. That is
 * what makes the comparison promise structural rather than hoped-for: choosing
 * looks to compare is a state change in this file, and this file cannot start
 * a generation. A new generation is only ever started by an explicit customer
 * action that calls the existing request store.
 *
 * WHAT IS HELD, AND FOR HOW LONG.
 *   - The active and original outfit selections (garment REFERENCES only).
 *   - Up to VTO_STUDIO_MAX_LOOKS generated looks, IN MEMORY ONLY. A look is an
 *     AI visualization bound to the exact garments that produced it; it is not
 *     evidence of ownership, fit or size, and it is never written to disk here.
 *     Saving one is a separate, explicit Dressing Room action.
 *   - A marker that the customer authorized a person photo for this session.
 *     The photo FILE itself stays owned by the request store (its cache
 *     lifecycle, sanitizer and cleanup are unchanged); this marker only decides
 *     whether "use the same photo" may be offered, and it expires.
 *
 * Nothing survives an account switch: every operation is keyed by the actor,
 * and a session for another actor reads as empty. Nothing survives expiry:
 * VTO_STUDIO_SESSION_TTL_MS of inactivity clears looks and the photo marker.
 */

import type { VtoGarmentInput, VtoGenerationResult } from '../../types/vto';
import {
  EMPTY_VTO_OUTFIT_SELECTION,
  pruneVtoOutfitSelection,
  vtoGarmentIdentity,
  vtoOutfitSelectionKey,
  type VtoOutfitSelection,
} from './vtoOutfitSelection';

/** Looks kept in memory. Each holds one result image as a data URI, so the
 *  bound is a memory bound as much as a UX one. */
export const VTO_STUDIO_MAX_LOOKS = 4;
/** Idle time after which the workspace is cleared. */
export const VTO_STUDIO_SESSION_TTL_MS = 30 * 60 * 1000;
/** How long an authorized person photo may be reused without re-selection. */
export const VTO_STUDIO_PERSON_TTL_MS = 15 * 60 * 1000;
/**
 * Upper bound on result text held in memory across all looks. A result can be
 * up to 8 MiB binary (~11.2M base64 characters), so four maximum-size looks
 * would hold ~43M characters. Past this budget the OLDEST looks are released;
 * the newest look always stays.
 */
export const VTO_STUDIO_MAX_RESIDENT_RESULT_CHARS = 24 * 1024 * 1024;

let sessionCounter = 0;

/**
 * Process-unique, never-reused session identity. Sessions live in memory only,
 * so uniqueness within the process is exactly the scope that matters: a ticket
 * or look id from an expired, reset or other-actor session can never equal one
 * from the session that replaced it, even though sequences restart at zero.
 */
export function nextVtoStudioSessionId(): string {
  sessionCounter += 1;
  return `s${sessionCounter}`;
}

export interface VtoStudioLookGarment {
  slot: 'top' | 'bottom' | 'full_body';
  identity: string;
  productRef: string;
  brand: string | null;
  /** Merchant destination for "continue shopping", when the garment has one. */
  productUrl: string | null;
  kind: 'commerce' | 'closet' | 'user_supplied';
  closetItemId: string | null;
}

export interface VtoStudioLook {
  id: string;
  requestId: string;
  selectionKey: string;
  garments: VtoStudioLookGarment[];
  dataUri: string;
  mediaType: string;
  width: number | null;
  height: number | null;
  isAiVisualization: true;
  createdAtMs: number;
}

export interface VtoStudioPending {
  requestKey: string;
  selectionKey: string;
  selection: VtoOutfitSelection;
}

export type VtoStudioCompareEntry = { kind: 'look'; lookId: string } | { kind: 'original_photo' };

export interface VtoStudioSession {
  /** Immutable for the session's life; part of every request key and look id. */
  sessionId: string;
  actorKey: string;
  original: VtoOutfitSelection;
  active: VtoOutfitSelection;
  looks: VtoStudioLook[];
  pending: VtoStudioPending | null;
  compare: VtoStudioCompareEntry[];
  personAuthorizedAtMs: number | null;
  lastActiveAtMs: number;
  /** Monotonic within the session; makes look and request keys unique. */
  sequence: number;
}

export function createVtoStudioSession(
  actorKey: string,
  nowMs: number,
  sessionId: string = nextVtoStudioSessionId(),
): VtoStudioSession {
  return {
    sessionId,
    actorKey,
    original: EMPTY_VTO_OUTFIT_SELECTION,
    active: EMPTY_VTO_OUTFIT_SELECTION,
    looks: [],
    pending: null,
    compare: [],
    personAuthorizedAtMs: null,
    lastActiveAtMs: nowMs,
    sequence: 0,
  };
}

/** The session for `actorKey`: the given one if it belongs to that actor and
 *  has not expired, otherwise a fresh empty one. */
export function ensureVtoStudioSession(
  session: VtoStudioSession | null,
  actorKey: string,
  nowMs: number,
): VtoStudioSession {
  if (!session || session.actorKey !== actorKey) return createVtoStudioSession(actorKey, nowMs);
  if (nowMs - session.lastActiveAtMs > VTO_STUDIO_SESSION_TTL_MS) return createVtoStudioSession(actorKey, nowMs);
  return session;
}

function touch(session: VtoStudioSession, nowMs: number): VtoStudioSession {
  return { ...session, lastActiveAtMs: nowMs };
}

/** Starting point of the workspace, e.g. the garment the customer launched
 *  from. Becomes both the active and the "return to" selection. */
export function startVtoStudioSelection(
  session: VtoStudioSession,
  selection: VtoOutfitSelection,
  nowMs: number,
): VtoStudioSession {
  return touch({ ...session, original: selection, active: selection, pending: null }, nowMs);
}

/** Replace the active selection (one garment replaced, added or removed). Does
 *  not generate. A request already in flight keeps its own selection. */
export function setVtoStudioActiveSelection(
  session: VtoStudioSession,
  selection: VtoOutfitSelection,
  nowMs: number,
): VtoStudioSession {
  return touch({ ...session, active: selection }, nowMs);
}

export function revertVtoStudioToOriginal(session: VtoStudioSession, nowMs: number): VtoStudioSession {
  return touch({ ...session, active: session.original }, nowMs);
}

// ── Person photo marker ────────────────────────────────────────────────────

export function markVtoStudioPersonAuthorized(session: VtoStudioSession, nowMs: number): VtoStudioSession {
  return touch({ ...session, personAuthorizedAtMs: nowMs }, nowMs);
}

export function clearVtoStudioPerson(session: VtoStudioSession): VtoStudioSession {
  return {
    ...session,
    personAuthorizedAtMs: null,
    compare: session.compare.filter((entry) => entry.kind !== 'original_photo'),
  };
}

/** Whether "use the same photo" may be offered. It never skips consent: the
 *  existing consent check still runs on the generation itself. */
export function canReuseVtoStudioPerson(session: VtoStudioSession, nowMs: number): boolean {
  return session.personAuthorizedAtMs !== null
    && nowMs - session.personAuthorizedAtMs <= VTO_STUDIO_PERSON_TTL_MS;
}

// ── Generation bookkeeping (the request itself is the request store's job) ──

/** Record that the customer explicitly started a generation for the ACTIVE
 *  selection. Returns the pending ticket the result must present to land. */
export function beginVtoStudioGeneration(
  session: VtoStudioSession,
  nowMs: number,
): { session: VtoStudioSession; pending: VtoStudioPending } {
  const sequence = session.sequence + 1;
  const pending: VtoStudioPending = {
    requestKey: `${session.actorKey}#${session.sessionId}#${sequence}`,
    selectionKey: vtoOutfitSelectionKey(session.active),
    selection: session.active,
  };
  return { session: touch({ ...session, sequence, pending }, nowMs), pending };
}

function lookGarment(slot: VtoStudioLookGarment['slot'], garment: VtoGarmentInput): VtoStudioLookGarment {
  const source = garment.source;
  return {
    slot,
    identity: vtoGarmentIdentity(garment),
    productRef: garment.productRef,
    brand: garment.brand,
    productUrl: typeof garment.productUrl === 'string' && /^https:\/\//.test(garment.productUrl)
      ? garment.productUrl
      : null,
    kind: source?.type === 'closet_item' ? 'closet' : source?.type === 'user_supplied_garment' ? 'user_supplied' : 'commerce',
    closetItemId: source?.type === 'closet_item' ? source.closetItemId : null,
  };
}

function garmentsOf(selection: VtoOutfitSelection): VtoStudioLookGarment[] {
  const out: VtoStudioLookGarment[] = [];
  if (selection.top) out.push(lookGarment('top', selection.top));
  if (selection.fullBody) out.push(lookGarment('full_body', selection.fullBody));
  if (selection.bottom) out.push(lookGarment('bottom', selection.bottom));
  return out;
}

export type VtoStudioRecordOutcome =
  | {
    recorded: true;
    session: VtoStudioSession;
    look: VtoStudioLook;
    /** The oldest look released by the count cap, if any (kept for callers of 2.0). */
    evicted: VtoStudioLook | null;
    /** Every look released, by the count cap and by the memory budget. */
    evictedAll: VtoStudioLook[];
  }
  | { recorded: false; session: VtoStudioSession; reason: 'stale' | 'wrong_actor' | 'duplicate' };

/**
 * Land a result. Only the CURRENT pending ticket for THIS actor may land; a
 * superseded, cancelled or foreign result is dropped. The look is bound to the
 * selection the request was made for -- not whatever is active now -- so a
 * garment swapped mid-generation can never relabel a look.
 */
export function recordVtoStudioLook(
  session: VtoStudioSession,
  actorKey: string,
  pending: VtoStudioPending,
  result: VtoGenerationResult,
  nowMs: number,
): VtoStudioRecordOutcome {
  if (actorKey !== session.actorKey) return { recorded: false, session, reason: 'wrong_actor' };
  if (!session.pending || session.pending.requestKey !== pending.requestKey) {
    return { recorded: false, session, reason: 'stale' };
  }
  if (session.looks.some((look) => look.requestId === result.requestId)) {
    return { recorded: false, session, reason: 'duplicate' };
  }
  const look: VtoStudioLook = {
    id: `look_${session.sessionId}_${session.sequence}`,
    requestId: result.requestId,
    selectionKey: pending.selectionKey,
    garments: garmentsOf(pending.selection),
    dataUri: result.dataUri,
    mediaType: result.mediaType,
    width: result.width,
    height: result.height,
    isAiVisualization: true,
    createdAtMs: nowMs,
  };
  const looks = [look, ...session.looks];
  const evicted = looks.length > VTO_STUDIO_MAX_LOOKS ? looks[looks.length - 1] : null;
  const kept = looks.slice(0, VTO_STUDIO_MAX_LOOKS);
  // Memory budget: release the oldest until the resident text fits. The newest
  // look (index 0) is never released by the budget.
  let resident = kept.reduce((n, l) => n + l.dataUri.length, 0);
  while (kept.length > 1 && resident > VTO_STUDIO_MAX_RESIDENT_RESULT_CHARS) {
    resident -= kept.pop()!.dataUri.length;
  }
  const keptIds = new Set(kept.map((l) => l.id));
  const evictedAll = looks.filter((l) => !keptIds.has(l.id));
  const evictedIds = new Set(evictedAll.map((l) => l.id));
  return {
    recorded: true,
    look,
    evicted,
    evictedAll,
    session: touch({
      ...session,
      looks: kept,
      pending: null,
      compare: session.compare.filter((entry) => !(entry.kind === 'look' && evictedIds.has(entry.lookId))),
    }, nowMs),
  };
}

/** A cancelled or failed generation clears its ticket so a late result for it
 *  can never land. */
export function settleVtoStudioPending(session: VtoStudioSession, pending: VtoStudioPending): VtoStudioSession {
  return session.pending?.requestKey === pending.requestKey ? { ...session, pending: null } : session;
}

export function removeVtoStudioLook(session: VtoStudioSession, lookId: string): VtoStudioSession {
  return {
    ...session,
    looks: session.looks.filter((look) => look.id !== lookId),
    compare: session.compare.filter((entry) => !(entry.kind === 'look' && entry.lookId === lookId)),
  };
}

// ── Comparison: existing results only, never a request ─────────────────────

export const VTO_STUDIO_MAX_COMPARE = 2;

/**
 * Toggle an entry in the comparison. At most two; choosing a third replaces
 * the oldest choice. The original photo is offered only while its marker is
 * live -- the file itself is not re-read or re-sent by comparing.
 */
export function toggleVtoStudioCompare(
  session: VtoStudioSession,
  entry: VtoStudioCompareEntry,
  nowMs: number,
): VtoStudioSession {
  const same = (a: VtoStudioCompareEntry) =>
    a.kind === entry.kind && (a.kind !== 'look' || (entry.kind === 'look' && a.lookId === entry.lookId));
  if (session.compare.some(same)) {
    return { ...session, compare: session.compare.filter((a) => !same(a)) };
  }
  if (entry.kind === 'look' && !session.looks.some((look) => look.id === entry.lookId)) return session;
  if (entry.kind === 'original_photo' && !canReuseVtoStudioPerson(session, nowMs)) return session;
  const next = [...session.compare, entry];
  return { ...session, compare: next.slice(-VTO_STUDIO_MAX_COMPARE) };
}

export interface VtoStudioComparison {
  entries: Array<{ kind: 'look'; look: VtoStudioLook } | { kind: 'original_photo' }>;
  /** Slots whose garment differs between the two looks -- the "what changed"
   *  line. Empty when fewer than two looks are being compared. */
  differingSlots: Array<VtoStudioLookGarment['slot']>;
}

/** Read-only view of the comparison. Resolves references; starts nothing. */
export function resolveVtoStudioComparison(session: VtoStudioSession, nowMs: number): VtoStudioComparison {
  const entries: VtoStudioComparison['entries'] = [];
  for (const entry of session.compare) {
    if (entry.kind === 'original_photo') {
      if (canReuseVtoStudioPerson(session, nowMs)) entries.push({ kind: 'original_photo' });
      continue;
    }
    const look = session.looks.find((l) => l.id === entry.lookId);
    if (look) entries.push({ kind: 'look', look });
  }
  const looks = entries.filter((e): e is { kind: 'look'; look: VtoStudioLook } => e.kind === 'look');
  const differingSlots: VtoStudioComparison['differingSlots'] = [];
  if (looks.length === 2) {
    for (const slot of ['top', 'full_body', 'bottom'] as const) {
      const a = looks[0].look.garments.find((g) => g.slot === slot)?.identity ?? null;
      const b = looks[1].look.garments.find((g) => g.slot === slot)?.identity ?? null;
      if (a !== b) differingSlots.push(slot);
    }
  }
  return { entries, differingSlots };
}

// ── Source lifecycle ───────────────────────────────────────────────────────

/**
 * A garment the customer deleted (e.g. a Closet item) leaves the workspace:
 * it is pruned from both selections, and every look that contains it is
 * removed -- a deleted item must not linger as an image of itself.
 */
export function pruneVtoStudioDeletedGarments(
  session: VtoStudioSession,
  isStillValid: (garment: VtoGarmentInput) => boolean,
  isLookGarmentValid: (garment: VtoStudioLookGarment) => boolean,
): VtoStudioSession {
  const keptLooks = session.looks.filter((look) => look.garments.every(isLookGarmentValid));
  const removedIds = new Set(session.looks.filter((l) => !keptLooks.includes(l)).map((l) => l.id));
  return {
    ...session,
    original: pruneVtoOutfitSelection(session.original, isStillValid),
    active: pruneVtoOutfitSelection(session.active, isStillValid),
    looks: keptLooks,
    compare: session.compare.filter((entry) => !(entry.kind === 'look' && removedIds.has(entry.lookId))),
  };
}

/** Every customer-visible word of the Studio workspace. No fit or size claim. */
export const VTO_STUDIO_SESSION_COPY = Object.freeze({
  looksTitle: 'Your looks',
  looksEmpty: 'Looks you create appear here for this session.',
  compareTitle: 'Compare',
  compareHint: 'Choose two looks to see them side by side. Comparing does not create a new try-on.',
  compareOriginal: 'Your photo',
  differsLine: 'Different: ',
  revert: 'Back to original selection',
  samePhoto: 'Use the same photo',
  saveToDressingRoom: 'Save to Dressing Room',
  shop: 'View item',
  aiBadge: 'AI visualization',
  disclaimer: 'Looks are AI visualizations. They do not show fit, size or ownership, and they are not kept after this session unless you save one.',
});
