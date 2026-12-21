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
import type { VtoOrigin } from '../../types/vto';
import { VtoLookCompare } from './VtoLookCompare';
import { VtoSaveToDressingRoom } from './VtoSaveToDressingRoom';

const SAVE_ORIGIN: Record<VtoStudioLook['garments'][number]['kind'], VtoOrigin> = {
  commerce: 'commerce_product',
  closet: 'closet_item',
  // User-supplied garments reach a try-on only through Elise's offer.
  user_supplied: 'elise',
};

/** The look's anchor garment: its top or one-piece, else its first piece. */
function primaryGarment(look: VtoStudioLook) {
  return look.garments.find((g) => g.slot === 'top' || g.slot === 'full_body') ?? look.garments[0] ?? null;
}

/**
 * Studio -> Dressing Room: the SAME quarantined, explicit save the try-on sheet
 * uses (nothing is written until the customer taps it and picks a room).
 */
export function renderVtoStudioLookSave(look: VtoStudioLook): React.ReactNode {
  const primary = primaryGarment(look);
  return (
    <VtoSaveToDressingRoom
      dataUri={look.dataUri}
      requestId={look.requestId}
      brand={primary?.kind === 'commerce' ? primary.brand : null}
      productRef={primary?.kind === 'commerce' ? primary.productRef : null}
      origin={primary ? SAVE_ORIGIN[primary.kind] : 'commerce_product'}
      testID={`vto-look-${look.id}-save`}
    />
  );
}

/** Seeds Elise's composer with the metadata-only draft, then opens Elise. */
export function styleVtoLookWithElise(look: VtoStudioLook, notes = ''): void {

  const seeded = seedEliseComposer({
    actorKey: currentActorScopeKey(),
    text: [buildVtoLookStylingDraft(buildVtoLookStylingContext(look)), notes].filter(Boolean).join(' '),
    source: 'vto_look',
  });
  if (seeded) router.push('/style-chat');
}

export function VtoStudioLooks({ testID = 'try-on-studio-looks' }: { testID?: string }) {
  const { gates, experiences } = useVtoOutfitControls();
  const styleLook = useCallback((look: VtoStudioLook, notes?:string) => styleVtoLookWithElise(look, notes), []);
  if (!isVtoOutfitAvailable(gates)) return null;
  const stylingOn = VTO_21_JOURNEYS_MOUNTED.style_item && experiences.resultAwareStyling === true;
  return (
    <View style={styles.block} testID={testID}>
      <VtoLookCompare testID={`${testID}-compare`} onStyleLook={stylingOn ? styleLook : undefined}
        renderSave={renderVtoStudioLookSave}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: SPACING.lg },
});
