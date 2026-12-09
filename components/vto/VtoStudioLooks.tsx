// VTO Evolution 2.0 -- the Try-On Studio's "Your looks" section.
//
// Renders nothing unless BOTH outfit gates are open (build flag + remote row).
// It reads the in-memory Studio session only: it cannot start a generation,
// pick a photo, open a camera or store anything, which keeps the Studio screen
// inside its existing "navigation, never generation" contract.
//
// VTO 2.1: when `outfit.experiences.resultAwareStyling` is on, each look offers
// "Style with Elise": it places an editable, metadata-only message in Elise's
// composer (an in-memory, actor-bound seed -- never a deep link, never sent
// automatically) and opens Elise. No image, link, Closet id or request id
// travels.

import React, { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';

import { SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { currentActorScopeKey } from '../../services/actorScope';
import { seedEliseComposer } from '../../services/style-chat/eliseComposerSeed';
import { isVtoOutfitAvailable } from '../../services/vto/vtoOutfitSelection';
import {
  buildVtoLookStylingContext,
  buildVtoLookStylingDraft,
  VTO_21_JOURNEYS_MOUNTED,
} from '../../services/vto/vtoResultStyling';
import type { VtoStudioLook } from '../../services/vto/vtoStudioSession';
import { VtoLookCompare } from './VtoLookCompare';

/** Seeds Elise's composer with the metadata-only draft, then opens Elise. */
export function styleVtoLookWithElise(look: VtoStudioLook): void {
  const seeded = seedEliseComposer({
    actorKey: currentActorScopeKey(),
    text: buildVtoLookStylingDraft(buildVtoLookStylingContext(look)),
    source: 'vto_look',
  });
  if (seeded) router.push('/style-chat');
}

export function VtoStudioLooks({ testID = 'try-on-studio-looks' }: { testID?: string }) {
  const { gates, experiences } = useVtoOutfitControls();
  const styleLook = useCallback((look: VtoStudioLook) => styleVtoLookWithElise(look), []);
  if (!isVtoOutfitAvailable(gates)) return null;
  const stylingOn = VTO_21_JOURNEYS_MOUNTED.style_item && experiences.resultAwareStyling === true;
  return (
    <View style={styles.block} testID={testID}>
      <VtoLookCompare testID={`${testID}-compare`} onStyleLook={stylingOn ? styleLook : undefined} />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: SPACING.lg },
});
