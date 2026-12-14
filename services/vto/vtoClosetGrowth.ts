// VTO 2.1 -- Closet growth (pure).
//
// "Make your wardrobe work harder": a restrained, optional invitation to add
// clothing the customer already owns, shown where a better Closet would change
// the answer (an empty or partial Wardrobe Gap, a replacement with nothing to
// choose from, a Studio with no owned pieces).
//
// It routes to the EXISTING owned-clothing intake only -- the Library Closet
// section's ClosetIntakeModal (camera or photo library -> owned inventory). It
// never opens the commerce Scanner, and it introduces no ingestion engine,
// image pipeline, bucket or classification endpoint. Adding clothing is never
// required: nothing waits on it, and nothing is resubmitted when it finishes.

export type VtoClosetGrowthAction = 'camera' | 'library';
export type VtoClosetGrowthPlacement = 'wardrobe_gap_empty' | 'wardrobe_gap_partial' | 'replacement' | 'studio';

/** Route params the Library reads. `returnTo: 'origin'` asks it to go back after a successful add. */
export interface VtoClosetGrowthRoute {
  pathname: '/library';
  params: { section: 'closet'; intake: VtoClosetGrowthAction; returnTo: 'origin' };
}

export function vtoClosetGrowthRoute(action: VtoClosetGrowthAction): VtoClosetGrowthRoute {
  return { pathname: '/library', params: { section: 'closet', intake: action, returnTo: 'origin' } };
}

/**
 * The Library's strict read of the intake params. Only the two known actions
 * open the intake, and only where direct intake exists in this build.
 */
export function parseVtoClosetGrowthIntake(
  params: { intake?: unknown; returnTo?: unknown } | null | undefined,
  directIntakeActive: boolean,
): { action: VtoClosetGrowthAction; returnToOrigin: boolean } | null {
  if (!directIntakeActive || !params) return null;
  const action = params.intake === 'camera' || params.intake === 'library' ? params.intake : null;
  if (!action) return null;
  return { action, returnToOrigin: params.returnTo === 'origin' };
}

/** Whether the prompt may show at all: only where the existing intake is available. */
export function canOfferVtoClosetGrowth(directIntakeActive: boolean): boolean {
  return directIntakeActive === true;
}

export const VTO_CLOSET_GROWTH_COPY = Object.freeze({
  title: 'Make your wardrobe work harder',
  body: 'Add more of the clothing you already own so Elise can create more personalized outfits using your wardrobe.',
  scan: 'Scan clothing',
  scanHint: 'Opens your camera to add a piece you own to your Closet',
  upload: 'Upload photos',
  uploadHint: 'Choose photos of pieces you own to add to your Closet',
  optional: 'Optional. Elise can still style without it.',
});

// ── Return from the Closet intake: a success-only availability signal ───────
//
// There is no app-wide "Closet changed" event, so the growth journey carries
// its own narrow one. Pressing a growth action records a DEPARTURE for this
// actor. The Library intake, opened from that action, reports its outcome:
//   committed -> the pieces are in the Closet now: the availability epoch for
//                that actor advances once and the originating surfaces re-read
//                the EXISTING Closet loader (read-only, no new cache).
//   review    -> the pieces went to the review queue; nothing new is available,
//                so nothing advances (no false success).
// A cancelled or failed intake reports nothing. Nothing here sends a request,
// asks Elise again, generates a try-on or touches entitlement.

/** How long after a growth press an intake outcome still belongs to it. */
export const VTO_CLOSET_GROWTH_RETURN_TTL_MS = 30 * 60 * 1000;

export type VtoClosetGrowthIntakeOutcome = 'committed' | 'review';
export type VtoClosetGrowthIntakeResult = 'refreshed' | 'pending_review' | 'ignored';

export interface VtoClosetAvailability {
  /** Advances once per committed add made from a growth action. */
  epoch: number;
  /** Actor scope key the latest advance belongs to; another actor ignores it. */
  actorKey: string | null;
}

let growthDeparture: { id: symbol; actorKey: string; atMs: number } | null = null;
let availability: VtoClosetAvailability = Object.freeze({ epoch: 0, actorKey: null });
const availabilityListeners = new Set<() => void>();

export function markVtoClosetGrowthDeparture(actorKey: string | null | undefined, nowMs: number = Date.now()): void {
  growthDeparture = typeof actorKey === 'string' && actorKey ? { id: Symbol(), actorKey, atMs: nowMs } : null;
}

// Capture once per modal opening. A late close or save must never consume
// a newer departure, even when the same customer opens the modal again.
export function currentGrowthDepartureId(): symbol | null {
  return growthDeparture?.id ?? null;
}

export function clearVtoClosetGrowthDeparture(id: symbol | null = currentGrowthDepartureId()): void {
  if (id === currentGrowthDepartureId()) growthDeparture = null;
}

export function recordVtoClosetGrowthIntake(
  outcome: VtoClosetGrowthIntakeOutcome,
  nowMs: number = Date.now(),
  id: symbol | null = currentGrowthDepartureId(),
): VtoClosetGrowthIntakeResult {
  if (id !== currentGrowthDepartureId()) return 'ignored';
  const departure = growthDeparture;
  growthDeparture = null;
  if (!departure || nowMs - departure.atMs > VTO_CLOSET_GROWTH_RETURN_TTL_MS || nowMs < departure.atMs) return 'ignored';
  if (outcome !== 'committed') return 'pending_review';
  availability = Object.freeze({ epoch: availability.epoch + 1, actorKey: departure.actorKey });
  for (const listener of [...availabilityListeners]) {
    try { listener(); } catch { /* a listener never blocks the others */ }
  }
  return 'refreshed';
}

export function getVtoClosetAvailability(): VtoClosetAvailability {
  return availability;
}

export function subscribeVtoClosetAvailability(listener: () => void): () => void {
  availabilityListeners.add(listener);
  return () => { availabilityListeners.delete(listener); };
}

/** The epoch that applies to THIS actor (0 when the latest advance was someone else's). */
export function vtoClosetAvailabilityEpochFor(value: VtoClosetAvailability, actorKey: string | null | undefined): number {
  return value.actorKey !== null && value.actorKey === actorKey ? value.epoch : 0;
}

export function __resetVtoClosetGrowthForTests(): void {
  growthDeparture = null;
  availability = Object.freeze({ epoch: 0, actorKey: null });
  availabilityListeners.clear();
}
