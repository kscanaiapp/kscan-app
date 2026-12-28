// VTO Evolution 2.0 -- the outfit gates, on their own so light surfaces (the
// Try-On Studio) can ask "is outfit on?" without loading the Closet readers.
//
// Closed until the remote row has been read, and closed whenever the build
// flag (EXPO_PUBLIC_VTO_OUTFIT_ENABLED, Staging certification only) is off -- in
// which case the remote row is not even read.

import { useEffect, useState } from 'react';

import { VTO_OUTFIT_ENABLED } from '../constants/featureFlags';
import {
  DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
  DISABLED_VTO_EXPERIENCES,
  getVtoRemoteConfig,
  type VtoExperienceControls,
} from '../services/vto/vtoFeatureControl';
import { DEFAULT_VTO_SUPPORTED_CATEGORIES } from '../services/vto/vtoEligibility';
import type { VtoOutfitGates } from '../services/vto/vtoOutfitSelection';

const CLOSED_GATES: VtoOutfitGates = Object.freeze({
  buildEnabled: false,
  remoteEnabled: false,
  supportedCategories: DEFAULT_VTO_SUPPORTED_CATEGORIES,
  bottomCategories: DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
});

/** The outfit gates for this build and the current remote row. Closed until
 *  the row has been read, and closed whenever the build flag is off. */
export function useVtoOutfitGates(): VtoOutfitGates {
  const [gates, setGates] = useState<VtoOutfitGates>(CLOSED_GATES);
  useEffect(() => {
    if (!VTO_OUTFIT_ENABLED) return undefined;
    let cancelled = false;
    void getVtoRemoteConfig().then((config) => {
      if (cancelled) return;
      setGates({
        buildEnabled: true,
        remoteEnabled: config.outfitEnabled === true,
        supportedCategories: config.supportedCategories,
        bottomCategories: config.outfitBottomCategories ?? DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
      });
    }).catch(() => {
      // An unreadable row leaves the gates closed.
    });
    return () => { cancelled = true; };
  }, []);
  return gates;
}

/**
 * VTO Evolution 2.1 -- the outfit gates plus the four `outfit.experiences`
 * switches, read from the same row in the same way. Closed (all false) until
 * the row is read, and closed when it cannot be read.
 */
export function useVtoOutfitControls(): { gates: VtoOutfitGates; experiences: VtoExperienceControls; integrated?: boolean } {
  const [state, setState] = useState<{ gates: VtoOutfitGates; experiences: VtoExperienceControls; integrated?: boolean }>({
    gates: CLOSED_GATES,
    experiences: DISABLED_VTO_EXPERIENCES,
  });
  useEffect(() => {
    if (!VTO_OUTFIT_ENABLED) return undefined;
    let cancelled = false;
    void getVtoRemoteConfig().then((config) => {
      if (cancelled) return;
      setState({
        gates: {
          buildEnabled: true,
          remoteEnabled: config.outfitEnabled === true,
          supportedCategories: config.supportedCategories,
          bottomCategories: config.outfitBottomCategories ?? DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
        },
        integrated: config.integratedIntelligenceV1 === true,
        experiences: config.experiences ?? DISABLED_VTO_EXPERIENCES,
      });
    }).catch(() => {
      // Unreadable row: stay closed.
    });
    return () => { cancelled = true; };
  }, []);
  return state;
}
