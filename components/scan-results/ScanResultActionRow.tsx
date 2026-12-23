import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LUXURY, RADIUS, SHADOWS, SPACING } from '../../constants/theme';

interface ScanResultActionRowProps {
  onSave?: () => void;
  onFindSimilar?: () => void;
  onAskStyleChat?: () => void;
  onAddToDressingRoom?: () => void;
  saveLabel?: string;
  findSimilarLabel?: string;
  askStyleChatLabel?: string;
  addToDressingRoomLabel?: string;
  /** Save has already happened and its button now opens Recent Scans. */
  saveOpensScreen?: boolean;
  /** Buttons that open another screen are off, with the reason, until this clears. */
  navigationHeld?: boolean;
  testID?: string;
  onLayout?: (event: LayoutChangeEvent) => void;
}

const NAVIGATION_HELD_REASON =
  'Your try-on is still running. You can open Elise and other screens when it finishes.';

/**
 * Sticky bottom action row for scan results.
 *
 * - Pinned at the bottom of the viewport, above safe area.
 * - Maps actions to existing app behavior (save, find similar, StyleChat, dressing room).
 * - Hides buttons if the corresponding behavior does not exist.
 * - Minimum 44×44 touch targets.
 */
export function ScanResultActionRow({
  onSave,
  onFindSimilar,
  onAskStyleChat,
  onAddToDressingRoom,
  saveLabel = 'Save to Closet',
  findSimilarLabel = 'Find Similar',
  askStyleChatLabel = 'Ask Elise',
  addToDressingRoomLabel = 'Add to Dressing Room',
  saveOpensScreen = false,
  navigationHeld = false,
  testID,
  onLayout,
}: ScanResultActionRowProps) {
  const insets = useSafeAreaInsets();

  const actions = [
    { label: saveLabel, onPress: onSave, opensScreen: saveOpensScreen },
    { label: findSimilarLabel, onPress: onFindSimilar },
    { label: askStyleChatLabel, onPress: onAskStyleChat, opensScreen: true },
    { label: addToDressingRoomLabel, onPress: onAddToDressingRoom },
  ].filter((a) => typeof a.onPress === 'function') as {
    label: string;
    onPress: () => void;
    opensScreen?: boolean;
  }[];

  if (actions.length === 0) return null;
  const isHeld = (action: { opensScreen?: boolean }) => navigationHeld && action.opensScreen === true;

  return (
    <View
      style={[
        styles.container,
        { paddingBottom: Math.max(SPACING.md, insets.bottom) },
      ]}
      testID={testID ?? 'scan-result-action-row'}
      onLayout={onLayout}
    >
      {actions.some(isHeld) ? (
        <Text
          style={styles.heldReason}
          accessibilityLiveRegion="polite"
          testID="scan-result-navigation-held"
        >
          {NAVIGATION_HELD_REASON}
        </Text>
      ) : null}
      <View style={styles.row}>
        {actions.map((action, index) => {
          const isPrimary = index === 0;
          const held = isHeld(action);
          return (
            <TouchableOpacity
              key={action.label}
              onPress={action.onPress}
              activeOpacity={0.86}
              accessibilityRole="button"
              disabled={held}
              accessibilityState={{ disabled: held }}
              accessibilityLabel={held ? `${action.label}. Unavailable: ${NAVIGATION_HELD_REASON}` : action.label}
              style={[
                styles.button,
                isPrimary ? styles.primaryButton : styles.secondaryButton,
                held && styles.heldButton,
              ]}
            >
              <Text
                style={[
                  styles.buttonText,
                  isPrimary ? styles.primaryButtonText : styles.secondaryButtonText,
                ]}
              >
                {action.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    // OPAQUE, deliberately. This was rgba(255, 253, 249, 0.96): 4% of whatever
    // scrolled underneath came through, which over a dark garment photo reduced
    // the button labels to low-contrast text on moving content. The colour is
    // the same warm canvas, just without the alpha.
    backgroundColor: LUXURY.colors.cream,
    borderTopWidth: 1,
    borderTopColor: LUXURY.colors.border,
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.md,
    ...SHADOWS.editorialRaised,
    zIndex: 50,
    elevation: 50,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    flexWrap: 'wrap',
  },
  button: {
    minHeight: 48,
    minWidth: 120,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    flex: 1,
  },
  primaryButton: {
    backgroundColor: LUXURY.colors.plum,
    ...SHADOWS.editorialSmall,
  },
  secondaryButton: {
    backgroundColor: 'transparent',
    borderWidth: 1.5,
    borderColor: LUXURY.colors.gold,
  },
  heldButton: {
    opacity: 0.6,
  },
  heldReason: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
    textAlign: 'center',
    marginBottom: SPACING.sm,
  },
  buttonText: {
    ...LUXURY.typography.cta,
    fontSize: 12,
    letterSpacing: 2.0,
    textAlign: 'center',
  },
  primaryButtonText: {
    color: LUXURY.colors.inverse,
  },
  secondaryButtonText: {
    color: LUXURY.colors.plum,
  },
});
