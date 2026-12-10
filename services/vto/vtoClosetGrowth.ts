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
