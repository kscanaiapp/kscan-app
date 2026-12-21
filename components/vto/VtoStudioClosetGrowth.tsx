// VTO 2.1 -- Closet growth in the Try-On Studio.
//
// Shown only when a 2.1 journey that draws on the Closet is on AND the
// customer's Closet has too few pieces that can be tried on to build a look
// (fewer than two). A Closet that is already sufficient never sees it. Reads
// the actor-scoped Closet through the existing owned-options hook; it starts
// nothing and blocks nothing.

import React from 'react';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { useVtoOwnedLookOptions } from '../../hooks/useVtoLookSources';
import { isVtoOutfitAvailable } from '../../services/vto/vtoOutfitSelection';
import { isVto21EliseJourneyEnabled } from '../../services/vto/vtoResultStyling';
import { VtoClosetGrowthPrompt } from './VtoClosetGrowthPrompt';

/** Below this many try-on-able Closet pieces the Studio offers Closet growth. */
export const VTO_STUDIO_CLOSET_GROWTH_THRESHOLD = 2;

export function VtoStudioClosetGrowth() {
  const { gates, experiences } = useVtoOutfitControls();
  const enabled = isVtoOutfitAvailable(gates)
    && (isVto21EliseJourneyEnabled('style_with_wardrobe', experiences) || isVto21EliseJourneyEnabled('replacement', experiences));
  const owned = useVtoOwnedLookOptions(enabled, gates);
  if (!enabled || owned.loading || owned.failed) return null;
  if (owned.options.length >= VTO_STUDIO_CLOSET_GROWTH_THRESHOLD) return null;
  return <VtoClosetGrowthPrompt placement="studio" testID="try-on-studio-closet-growth" />;
}
