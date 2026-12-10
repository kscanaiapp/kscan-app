// VTO 2.1 -- "Style with my wardrobe" on a commerce product.
//
// Opens a NEW Elise conversation bound to this product, for this actor only,
// with an editable request pre-filled ("Show me how I could style this with
// clothing I already own."). Nothing is sent: opening spends no request, no
// quota, no model call and no entitlement. The customer edits, sends or
// discards the request in Elise.
//
// The product is the garment the EXISTING commerce authority built for this
// card (vtoCommerceGarment.ts); nothing here accepts an arbitrary URL or a
// client-supplied identity. Renders nothing unless the journey is mounted,
// the Wardrobe Gap control is on, the outfit gates are open and a customer is
// signed in.

import React, { useCallback } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { useAuthSession } from '../../contexts/AuthSessionContext';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { currentActorScopeKey } from '../../services/actorScope';
import {
  prepareEliseProductStylingHandoff,
  toEliseProductAnchor,
} from '../../services/style-chat/eliseProductStylingHandoff';
import { isVtoOutfitAvailable } from '../../services/vto/vtoOutfitSelection';
import { isVto21EliseJourneyEnabled } from '../../services/vto/vtoResultStyling';
import type { VtoGarmentInput } from '../../types/vto';

export const STYLE_WITH_MY_WARDROBE_LABEL = 'Style with my wardrobe';

export interface StyleWithMyWardrobeEntryProps {
  garment: VtoGarmentInput;
  garmentTitle: string;
  testID?: string;
}

export function StyleWithMyWardrobeEntry({ garment, garmentTitle, testID = 'style-with-my-wardrobe' }: StyleWithMyWardrobeEntryProps) {
  const { user } = useAuthSession();
  const { gates, experiences } = useVtoOutfitControls();
  const anchor = toEliseProductAnchor(garment, garmentTitle);
  const visible = Boolean(user?.id)
    && Boolean(anchor)
    && isVtoOutfitAvailable(gates)
    && isVto21EliseJourneyEnabled('style_with_wardrobe', experiences);

  const open = useCallback(() => {
    const id = prepareEliseProductStylingHandoff({ actorKey: currentActorScopeKey(), anchor });
    if (id) router.push('/style-chat');
  }, [anchor]);

  if (!visible) return null;
  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={`${STYLE_WITH_MY_WARDROBE_LABEL}: ${garmentTitle}`}
      accessibilityHint="Opens Elise with a request you can edit before sending"
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      testID={testID}
    >
      <Text style={styles.label}>{STYLE_WITH_MY_WARDROBE_LABEL}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    marginTop: SPACING.xs,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.plum,
  },
  pressed: { opacity: 0.7 },
  label: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.plum, letterSpacing: 0.3 },
});
