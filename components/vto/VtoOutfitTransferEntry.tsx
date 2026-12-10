// VTO Evolution 2.1 -- the Scanner result's "Recreate this look" entry.
//
// Renders NOTHING unless every gate is open: the VTO UI build flag, both
// outfit gates (build + remote) and the remote `outfit.experiences.
// outfitTransfer` switch -- and only for a multi-item result whose detections
// the Scanner already produced. It never re-scans and never receives the
// inspiration photo; the panel works from the detections and verified commerce.
// The panel expands inline in the result surface: no modal of its own.

import React, { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { VTO_UI_ENABLED } from '../../constants/featureFlags';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import type { ItemCommerceCard } from '../../services/multiItemCommerce';
import type { OutfitConfirmationCandidate } from '../../services/outfitConfirmation/outfitDetectionBridge';
import { isVtoOutfitAvailable } from '../../services/vto/vtoOutfitSelection';
import { VtoOutfitTransferPanel } from './VtoOutfitTransferPanel';

export const VTO_OUTFIT_TRANSFER_MIN_PIECES = 2;

export function shouldOfferVtoOutfitTransfer(input: {
  uiEnabled: boolean;
  outfitAvailable: boolean;
  outfitTransfer: boolean;
  candidateCount: number;
}): boolean {
  return input.uiEnabled && input.outfitAvailable && input.outfitTransfer
    && input.candidateCount >= VTO_OUTFIT_TRANSFER_MIN_PIECES;
}

export function VtoOutfitTransferEntry({
  candidates,
  cardsByCandidateId,
  testID = 'vto-recreate-look-entry',
}: {
  candidates: readonly OutfitConfirmationCandidate[];
  cardsByCandidateId: ReadonlyMap<string, ItemCommerceCard>;
  testID?: string;
}) {
  const { gates, experiences } = useVtoOutfitControls();
  const [open, setOpen] = useState(false);
  if (!shouldOfferVtoOutfitTransfer({
    uiEnabled: VTO_UI_ENABLED,
    outfitAvailable: isVtoOutfitAvailable(gates),
    outfitTransfer: experiences.outfitTransfer,
    candidateCount: Array.isArray(candidates) ? candidates.length : 0,
  })) return null;
  return (
    <>
      {open ? null : (
      <Pressable
        onPress={() => setOpen(true)}
        style={styles.cta}
        accessibilityRole="button"
        accessibilityLabel="Recreate this look"
        accessibilityState={{ expanded: open }}
        accessibilityHint="Shows the pieces in this photo so you can choose your own or similar items, then try the look on. Nothing is generated until you start it."
        testID={testID}
      >
        <Text style={styles.ctaText}>Recreate this look</Text>
      </Pressable>
      )}
      {open ? (
        <VtoOutfitTransferPanel
          onClose={() => setOpen(false)}
          candidates={candidates}
          cardsByCandidateId={cardsByCandidateId}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  cta: {
    marginTop: SPACING.md,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: LUXURY.colors.plum,
    alignItems: 'center',
  },
  ctaText: { ...LUXURY.typography.body, fontSize: 15, color: LUXURY.colors.plum, letterSpacing: 0.4 },
});
