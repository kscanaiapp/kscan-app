/**
 * VTO Evolution 2.0 -- the one in-memory Try-On Studio session.
 *
 * A thin holder around the pure functions in vtoStudioSession.ts. It owns no
 * transport and no storage: looks live in memory for the app process only.
 *
 * ACTOR SAFETY WITHOUT TOUCHING AUTH. Every read and write first passes through
 * ensureVtoStudioSession with the CURRENT actor key, so a session that belongs
 * to another account -- or that has expired -- reads as empty and is replaced
 * on the next write. No change to the authentication provider is needed for
 * an account switch to clear the workspace.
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
} from './vtoStudioSession';

type Listener = () => void;

let session: VtoStudioSession | null = null;
const listeners = new Set<Listener>();

function now(): number {
  return Date.now();
}

function current(): VtoStudioSession {
  const ensured = ensureVtoStudioSession(session, currentActorScopeKey(), now());
  if (ensured !== session) session = ensured;
  return ensured;
}

function commit(next: VtoStudioSession): void {
  session = next;
  for (const listener of listeners) listener();
}

export function getVtoStudioSession(): VtoStudioSession {
  return current();
}

export function subscribeVtoStudioSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetVtoStudioSession(): void {
  session = null;
  for (const listener of listeners) listener();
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
