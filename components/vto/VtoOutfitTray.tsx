// VTO Evolution 2.0 -- the outfit tray inside the existing try-on sheet.
//
// Shows EXACTLY which garments will be sent, one row per slot, and lets the
// customer remove or replace a lower garment before generating. It draws a
// selection and reports intents; it never starts a generation and never reads
// storage itself (candidates are handed in by useVtoOutfitBottomCandidates).
// Rendered only when the outfit gates are open, so with the gates closed the
// sheet is pixel-identical to today's single-garment sheet.

import React from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import type { VtoGarmentInput } from '../../types/vto';
import { VTO_OUTFIT_COPY as COPY, type VtoOutfitSelection } from '../../services/vto/vtoOutfitSelection';
import type { VtoOutfitCandidate } from '../../hooks/useVtoOutfit';

export interface VtoOutfitTrayProps {
  selection: VtoOutfitSelection;
  /** Display title of the launched (upper / one-piece) garment. */
  primaryTitle: string;
  candidates: VtoOutfitCandidate[];
  candidatesLoading: boolean;
  /** A candidate being resolved, so its chip shows progress. */
  resolvingId: string | null;
  notice: string | null;
  disabled: boolean;
  onChooseBottom: (candidate: VtoOutfitCandidate) => void;
  onRemoveBottom: () => void;
  testID?: string;
}

function GarmentRow({ label, title, garment, action }: {
  label: string;
  title: string;
  garment: VtoGarmentInput | null;
  action?: React.ReactNode;
}) {
  return (
    <View style={styles.row}>
      {garment?.imageUrl ? (
        <Image source={{ uri: garment.imageUrl }} style={styles.thumb} resizeMode="cover" accessibilityIgnoresInvertColors />
      ) : (
        <View style={[styles.thumb, styles.thumbEmpty]} />
      )}
      <View style={styles.rowText}>
        <Text style={styles.slotLabel}>{label.toUpperCase()}</Text>
        <Text style={styles.garmentTitle} numberOfLines={1}>{title}</Text>
      </View>
      {action}
    </View>
  );
}

export function VtoOutfitTray({
  selection,
  primaryTitle,
  candidates,
  candidatesLoading,
  resolvingId,
  notice,
  disabled,
  onChooseBottom,
  onRemoveBottom,
  testID = 'vto-outfit-tray',
}: VtoOutfitTrayProps) {
  const primary = selection.fullBody ?? selection.top;
  const primaryLabel = selection.fullBody ? COPY.slotLabels.full_body : COPY.slotLabels.top;
  const bottom = selection.bottom;

  return (
    <View style={styles.container} testID={testID}>
      <Text style={styles.title} accessibilityRole="header">{COPY.trayTitle}</Text>
      <GarmentRow label={primaryLabel} title={primaryTitle} garment={primary} />

      {selection.fullBody ? null : bottom ? (
        <GarmentRow
          label={COPY.slotLabels.bottom}
          title={bottom.brand ?? 'Your Closet piece'}
          garment={bottom}
          action={(
            <Pressable
              onPress={onRemoveBottom}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={`${COPY.remove} ${COPY.slotLabels.bottom.toLowerCase()}`}
              testID={`${testID}-remove-bottom`}
              style={styles.textAction}
            >
              <Text style={styles.textActionLabel}>{COPY.remove}</Text>
            </Pressable>
          )}
        />
      ) : (
        <Text style={styles.hint}>{COPY.emptySlot.bottom}</Text>
      )}

      {selection.fullBody ? null : (
        <View>
          {candidatesLoading ? <ActivityIndicator accessibilityLabel="Loading your Closet bottoms" /> : null}
          {candidates.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {candidates.map((candidate) => {
                const selected = bottom?.source?.type === 'closet_item'
                  && bottom.productRef.endsWith(candidate.id);
                return (
                  <Pressable
                    key={candidate.id}
                    onPress={() => onChooseBottom(candidate)}
                    disabled={disabled || resolvingId !== null}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: disabled || resolvingId !== null }}
                    accessibilityLabel={`${bottom ? COPY.replace : COPY.emptySlot.bottom}: ${candidate.title}`}
                    testID={`${testID}-candidate-${candidate.id}`}
                    style={[styles.chip, selected ? styles.chipSelected : null]}
                  >
                    {candidate.thumbnailUri ? (
                      <Image source={{ uri: candidate.thumbnailUri }} style={styles.chipThumb} accessibilityIgnoresInvertColors />
                    ) : null}
                    <Text style={styles.chipLabel} numberOfLines={1}>{candidate.title}</Text>
                    {resolvingId === candidate.id ? <ActivityIndicator size="small" /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}
        </View>
      )}

      {notice ? <Text style={styles.notice} testID={`${testID}-notice`}>{notice}</Text> : null}
      <Text style={styles.disclaimer}>{COPY.aiNotice}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: SPACING.sm,
    padding: SPACING.md,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.hairline,
    backgroundColor: LUXURY.colors.warmWhite,
  },
  title: { ...LUXURY.typography.body, fontSize: 13, letterSpacing: 1.2, color: LUXURY.colors.graphite },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  thumb: { width: 44, height: 56, borderRadius: RADIUS.sm, backgroundColor: LUXURY.colors.champagne },
  thumbEmpty: { borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.border },
  rowText: { flex: 1 },
  slotLabel: { ...LUXURY.typography.body, fontSize: 11, letterSpacing: 1.4, color: LUXURY.colors.stone },
  garmentTitle: { ...LUXURY.typography.body, fontSize: 15, color: LUXURY.colors.ink },
  hint: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.graphite },
  textAction: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: SPACING.sm },
  textActionLabel: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.plum },
  chips: { gap: SPACING.sm, paddingVertical: SPACING.xs },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    minHeight: 44,
    paddingHorizontal: SPACING.sm,
    borderRadius: RADIUS.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.borderStrong,
    backgroundColor: LUXURY.colors.ivory,
  },
  chipSelected: { borderColor: LUXURY.colors.plum, backgroundColor: LUXURY.colors.plumMuted },
  chipThumb: { width: 28, height: 28, borderRadius: RADIUS.sm },
  chipLabel: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.ink, maxWidth: 140 },
  notice: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.goldText },
  disclaimer: { ...LUXURY.typography.body, fontSize: 12, lineHeight: 17, color: LUXURY.colors.stone },
});
