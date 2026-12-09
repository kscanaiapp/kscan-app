// VTO Evolution 2.0 -- the Try-On Studio's "Your looks" section.
//
// Renders nothing unless BOTH outfit gates are open (build flag + remote row).
// It reads the in-memory Studio session only: it cannot start a generation,
// pick a photo, open a camera or store anything, which keeps the Studio screen
// inside its existing "navigation, never generation" contract.

import React from 'react';
import { StyleSheet, View } from 'react-native';

import { SPACING } from '../../constants/theme';
import { useVtoOutfitGates } from '../../hooks/useVtoOutfitGates';
import { isVtoOutfitAvailable } from '../../services/vto/vtoOutfitSelection';
import { VtoLookCompare } from './VtoLookCompare';

export function VtoStudioLooks({ testID = 'try-on-studio-looks' }: { testID?: string }) {
  const gates = useVtoOutfitGates();
  if (!isVtoOutfitAvailable(gates)) return null;
  return (
    <View style={styles.block} testID={testID}>
      <VtoLookCompare testID={`${testID}-compare`} />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: SPACING.lg },
});
