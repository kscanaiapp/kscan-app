// VTO 2.1 -- "Make your wardrobe work harder".
//
// A quiet, optional invitation to add clothing the customer already owns.
// Both actions open the EXISTING owned-clothing intake in the Library Closet
// section (camera or photo library -> owned inventory); "Scan clothing" never
// opens the commerce Scanner. Rendered only where that intake exists in this
// build, and only where the caller decided a fuller Closet would change the
// answer. Nothing waits on it and nothing is sent when it is used.

import React, { useCallback } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { CLOSET_DIRECT_INTAKE_ACTIVE } from '../../constants/featureFlags';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { currentActorScopeKey } from '../../services/actorScope';
import {
  canOfferVtoClosetGrowth,
  markVtoClosetGrowthDeparture,
  VTO_CLOSET_GROWTH_COPY,
  vtoClosetGrowthRoute,
  type VtoClosetGrowthAction,
  type VtoClosetGrowthPlacement,
} from '../../services/vto/vtoClosetGrowth';

export interface VtoClosetGrowthPromptProps {
  placement: VtoClosetGrowthPlacement;
  /** Shown above the invitation (e.g. the no-match copy). Plain text only. */
  lead?: string | null;
  testID?: string;
}

export function VtoClosetGrowthPrompt({ placement, lead, testID }: VtoClosetGrowthPromptProps) {
  const open = useCallback((action: VtoClosetGrowthAction) => {
    // Remember who left from here, so only THIS actor's committed add makes the
    // originating screen re-read its Closet on return.
    markVtoClosetGrowthDeparture(currentActorScopeKey());
    router.push(vtoClosetGrowthRoute(action) as never);
  }, []);
  if (!canOfferVtoClosetGrowth(CLOSET_DIRECT_INTAKE_ACTIVE)) return null;
  const id = testID ?? `vto-closet-growth-${placement}`;
  return (
    <View style={styles.card} testID={id}>
      {lead ? <Text style={styles.lead}>{lead}</Text> : null}
      <Text style={styles.title} accessibilityRole="header">{VTO_CLOSET_GROWTH_COPY.title}</Text>
      <Text style={styles.body}>{VTO_CLOSET_GROWTH_COPY.body}</Text>
      <View style={styles.row}>
        <Pressable
          onPress={() => open('camera')}
          accessibilityRole="button"
          accessibilityHint={VTO_CLOSET_GROWTH_COPY.scanHint}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          testID={`${id}-scan`}
        >
          <Text style={styles.actionText}>{VTO_CLOSET_GROWTH_COPY.scan}</Text>
        </Pressable>
        <Pressable
          onPress={() => open('library')}
          accessibilityRole="button"
          accessibilityHint={VTO_CLOSET_GROWTH_COPY.uploadHint}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          testID={`${id}-upload`}
        >
          <Text style={styles.actionText}>{VTO_CLOSET_GROWTH_COPY.upload}</Text>
        </Pressable>
      </View>
      <Text style={styles.optional}>{VTO_CLOSET_GROWTH_COPY.optional}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: SPACING.md,
    padding: SPACING.md,
    gap: SPACING.xs,
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.hairline,
    backgroundColor: LUXURY.colors.warmWhite,
  },
  lead: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.graphite, marginBottom: SPACING.xs },
  title: { ...LUXURY.typography.body, fontSize: 15, color: LUXURY.colors.ink, letterSpacing: 0.4 },
  body: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.graphite },
  row: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.xs },
  action: {
    minHeight: 44,
    paddingHorizontal: SPACING.md,
    justifyContent: 'center',
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.plum,
  },
  pressed: { opacity: 0.7 },
  actionText: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.plum },
  optional: { ...LUXURY.typography.body, fontSize: 11, color: LUXURY.colors.stone, marginTop: SPACING.xs },
});
