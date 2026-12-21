// VTO Evolution 2.1 -- Try-On Studio entries for the 2.1 journeys.
//
// Shows only journeys that are mounted in this build AND whose remote
// experience switch is on, while both outfit gates are open (all default OFF).
// Compare and Style with Elise live on the looks themselves (VtoStudioLooks).
// Every entry goes to an existing route; nothing here starts a try-on.

import React, { useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { LUXURY, SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { isVtoOutfitAvailable } from '../../services/vto/vtoOutfitSelection';
import {
  resolveVto21EntryActions,
  VTO_21_ENTRY_COPY,
  VTO_21_ENTRY_HINTS,
  type Vto21EntryAction,
} from '../../services/vto/vtoResultStyling';
import { getVtoStudioSession, subscribeVtoStudioSession } from '../../services/vto/vtoStudioSessionStore';
import { SecondaryButton } from '../luxury';
import { VtoStudioClosetGrowth } from './VtoStudioClosetGrowth';

/** One destination per entry; each is an existing route. */
export function goToVto21Entry(action: Vto21EntryAction): void {
  switch (action) {
    case 'recreate_look':
      router.push('/scan');
      return;
    default:
      // Not mounted in this build: resolveVto21EntryActions never offers it.
  }
}

export function VtoStudio21Entries({ testID = 'try-on-studio-21' }: { testID?: string }) {
  const { gates, experiences } = useVtoOutfitControls();
  const session = useSyncExternalStore(subscribeVtoStudioSession, getVtoStudioSession);
  const actions = resolveVto21EntryActions({
    outfitAvailable: isVtoOutfitAvailable(gates),
    experiences,
    looksInSession: session.looks.length,
  // Compare and "Style with Elise" act on a specific look, so they live in the
  // looks section (VtoStudioLooks), not here.
  }).filter((action) => action !== 'compare_looks' && action !== 'style_item');
  // VTO 2.1 Closet growth renders itself only when a Closet-based journey is
  // on and the Closet is too thin to build a look; otherwise nothing.
  if (actions.length === 0) return <VtoStudioClosetGrowth />;
  return (
    <View style={styles.block} testID={testID}>
      {actions.map((action) => (
        <View key={action} style={styles.entry}>
          <SecondaryButton
            title={VTO_21_ENTRY_COPY[action]}
            accessibilityHint={VTO_21_ENTRY_HINTS[action]}
            onPress={() => goToVto21Entry(action)}
            testID={`${testID}-${action}`}
          />
          <Text style={styles.hint}>{VTO_21_ENTRY_HINTS[action]}</Text>
        </View>
      ))}
      <VtoStudioClosetGrowth />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: SPACING.lg, gap: SPACING.md },
  entry: { gap: SPACING.xs },
  hint: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.graphite },
});
