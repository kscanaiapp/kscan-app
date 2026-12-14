/**
 * VTO Evolution 2.0 -- the one in-memory Try-On Studio session.
 *
 * A thin holder around the pure functions in vtoStudioSession.ts. It owns no
 * transport and no storage: looks live in memory for the app process only.
 *
 * ACTOR SAFETY WITHOUT TOUCHING AUTH. Every read and write first passes through
 * ensureVtoStudioSession with the CURRENT actor key, so a session that belongs
 * to another account -- or that has expired -- reads as empty and is replaced
 * on the next write.
 *
 * RESIDENCY (VTO 2.1 §23). Access-time replacement keeps reads correct but
 * would leave an idle or previous-actor session's results in memory until the
 * next access. So:
 *   - an expiry timer releases an idle session at the end of its TTL, whether
 *     or not anything reads it again; and
 *   - resetVtoStudioSession() is called from the app's single actor-boundary
 *     reset (AuthSessionContext.resetActorScopedRuntimeState), so an account
 *     switch releases the previous actor's looks immediately.
 */

import { currentActorScopeKey } from '../actorScope';
import type { VtoGenerationResult } from '../../types/vto';
import type { VtoOutfitSelection } from './vtoOutfitSelection';
import {
  beginVtoStudioGeneration,
  ensureVtoStudioSession,
  markVtoStudioPersonAuthorized,
  recordVtoStudioLook,
  removeVtoStudioLook,
  revertVtoStudioToOriginal,
  setVtoStudioActiveSelection,
  settleVtoStudioPending,
  startVtoStudioSelection,
  toggleVtoStudioCompare,
  type VtoStudioCompareEntry,
  type VtoStudioPending,
  type VtoStudioSession,
  VTO_STUDIO_SESSION_TTL_MS,
} from './vtoStudioSession';

type Listener = () => void;

let session: VtoStudioSession | null = null;
const listeners = new Set<Listener>();
let expiryTimer: ReturnType<typeof setTimeout> | null = null;

function now(): number {
  return Date.now();
}

function current(): VtoStudioSession {
  const ensured = ensureVtoStudioSession(session, currentActorScopeKey(), now());
  if (ensured !== session) session = ensured;
  return ensured;
}

function notify(): void {
  for (const listener of listeners) listener();
}

function clearExpiryTimer(): void {
  if (expiryTimer !== null) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
}

/**
 * Release the session if it has been idle past its TTL. Called by the expiry
 * timer; safe to call at any time. Returns whether a session was released.
 */
export function sweepExpiredVtoStudioSession(): boolean {
  if (!session || now() - session.lastActiveAtMs <= VTO_STUDIO_SESSION_TTL_MS) {
    if (session) scheduleExpiry();
    return false;
  }
  session = null;
  clearExpiryTimer();
  notify();
  return true;
}

function scheduleExpiry(): void {
  clearExpiryTimer();
  if (!session) return;
  const dueInMs = Math.max(0, session.lastActiveAtMs + VTO_STUDIO_SESSION_TTL_MS + 1 - now());
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    sweepExpiredVtoStudioSession();
  }, dueInMs);
  releaseHostHold(expiryTimer);
}

/**
 * The expiry timer is housekeeping: it must never be the thing that keeps a
 * host process alive (on Node a 30-minute timer would hold a test run or a
 * server-side render open for 30 minutes). Hosts whose timer handle can be
 * unref'd get it unref'd; React Native's numeric handles are left as they are.
 */
function releaseHostHold(handle: unknown): void {
  if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
    const unref = (handle as { unref?: unknown }).unref;
    if (typeof unref === 'function') unref.call(handle);
  }
}

function commit(next: VtoStudioSession): void {
  session = next;
  scheduleExpiry();
  notify();
}

export function getVtoStudioSession(): VtoStudioSession {
  return current();
}

export function subscribeVtoStudioSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Drop the whole workspace now (actor boundary, start over). */
export function resetVtoStudioSession(): void {
  clearExpiryTimer();
  session = null;
  notify();
}

export function studioStartSelection(selection: VtoOutfitSelection): void {
  commit(startVtoStudioSelection(current(), selection, now()));
}

export function studioSetActiveSelection(selection: VtoOutfitSelection): void {
  commit(setVtoStudioActiveSelection(current(), selection, now()));
}

export function studioRevertToOriginal(): void {
  commit(revertVtoStudioToOriginal(current(), now()));
}

export function studioMarkPersonAuthorized(): void {
  commit(markVtoStudioPersonAuthorized(current(), now()));
}

/** Call in the same handler as the explicit Generate tap. */
export function studioBeginGeneration(): VtoStudioPending {
  const begun = beginVtoStudioGeneration(current(), now());
  commit(begun.session);
  return begun.pending;
}

/** Land a result for a ticket. A stale or foreign result is dropped. */
export function studioRecordResult(pending: VtoStudioPending, result: VtoGenerationResult): boolean {
  const outcome = recordVtoStudioLook(current(), currentActorScopeKey(), pending, result, now());
  if (outcome.recorded) commit(outcome.session);
  return outcome.recorded;
}

export function studioSettlePending(pending: VtoStudioPending): void {
  commit(settleVtoStudioPending(current(), pending));
}

export function studioToggleCompare(entry: VtoStudioCompareEntry): void {
  commit(toggleVtoStudioCompare(current(), entry, now()));
}

export function studioRemoveLook(lookId: string): void {
  commit(removeVtoStudioLook(current(), lookId));
}
