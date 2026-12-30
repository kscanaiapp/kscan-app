import { useCallback } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { CONTENT_MAX_WIDTH } from '../../services/responsiveLayout';
import { STYLE_CHAT_COPY } from '../../constants/styleChat';
import { ELISE_IDENTITY } from '../../constants/elise';
import { useStylistIdentity } from '../../hooks/useStylistIdentity';
import { AnimatedStylistAvatar } from '../stylist/AnimatedStylistAvatar';
import { useStylistAvatarVisual } from '../../hooks/useStylistAvatarVisual';
import { useAuthSession } from '../../contexts/AuthSessionContext';

interface StyleChatHeaderProps {
  showBadge?: boolean;
  isThinking?: boolean;
  sessionId?: string;
  onScanPress?: () => void;
  scanDisabled?: boolean;
  scanDisabledHint?: string;
}

export function navigateStyleChatHome() {
  router.dismissTo('/');
}

/**
 * Android Back leaves Elise for Home. A conversation opened about something (a scan
 * result, a try-on look) goes back to that instead, so the customer keeps it.
 */
export function useStyleChatHomeBackHandler(
  bypassRef?: { current: boolean },
  returnToOrigin = false,
) {
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        if (bypassRef?.current) return false;
        if (returnToOrigin && router.canGoBack()) return false;
        navigateStyleChatHome();
        return true;
      });

      return () => {
        subscription.remove();
      };
    }, [bypassRef, returnToOrigin])
  );
}

export function StyleChatHeader({
  showBadge = false,
  isThinking = false,
  sessionId,
  onScanPress,
  scanDisabled = false,
  scanDisabledHint,
}: StyleChatHeaderProps) {
  const insets = useSafeAreaInsets();
  const { identity } = useStylistIdentity();
  const { user } = useAuthSession();
  const { visualAvatarId, reducedMotion, isSpeaking, visual } = useStylistAvatarVisual({
    actorId: user?.id ?? null, sessionId, avatarId: identity.avatarId, isThinking,
  });

  const displayName = identity.displayName;
  const headerAccessibilityLabel = `${displayName}, ${ELISE_IDENTITY.role}`;

  let avatarState: 'idle' | 'thinking' | 'speaking' = 'idle';
  if (isSpeaking) {
    avatarState = 'speaking';
  } else if (isThinking) {
    avatarState = 'thinking';
  }

  return (
    <View
      testID="style-chat-header"
      style={styles.container}
    >
      <View
        style={[
          styles.topRow,
          { paddingTop: Math.max(SPACING.xl, insets.top + SPACING.sm) },
        ]}
      >
        <View
          style={styles.avatarWrap}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <AnimatedStylistAvatar
            avatarId={visualAvatarId}
            size={67}
            state={avatarState}
            mouthState={visual.mouthState}
            mouthTransition={visual.mouthTransition}
            motion={visual.motion}
            reducedMotion={reducedMotion}
            accessibilityLabel={`${displayName} avatar`}
          />
        </View>

        <View
          style={styles.stylistText}
          accessible
          accessibilityRole="header"
          accessibilityLabel={headerAccessibilityLabel}
        >
          <Text style={styles.stylistName} numberOfLines={1} maxFontSizeMultiplier={1.4}>
            {displayName}
          </Text>
          <Text style={styles.stylistGreeting} numberOfLines={1} maxFontSizeMultiplier={1.3}>
            {ELISE_IDENTITY.role}
          </Text>
        </View>
        {isSpeaking || isThinking ? (
          <View
            style={[
              styles.statusDot,
              isSpeaking && styles.statusDotActive,
              isThinking && !isSpeaking && styles.statusDotThinking,
            ]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
        ) : null}
        {showBadge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText} maxFontSizeMultiplier={1.2}>
              {STYLE_CHAT_COPY.premiumBadge}
            </Text>
          </View>
        ) : null}

        <Pressable
          testID="style-chat-home-button"
          accessibilityRole="button"
          accessibilityLabel="Return to Home"
          accessibilityHint="Closes StyleChat and returns to the Home screen"
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={navigateStyleChatHome}
          style={({ pressed }) => [styles.navButton, styles.navButtonLeft, pressed ? styles.navButtonPressed : null]}
        >
          <Text style={styles.navButtonText} maxFontSizeMultiplier={1.2}>Home</Text>
        </Pressable>

        {onScanPress ? (
          <Pressable
            testID="style-chat-scan-button"
            accessibilityRole="button"
            accessibilityLabel="Add visual context"
            accessibilityHint={
              scanDisabled
                ? scanDisabledHint ?? 'Remove an image before adding another.'
                : 'Choose the camera or upload images from your photo library'
            }
            accessibilityState={{ disabled: scanDisabled }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            onPress={onScanPress}
            disabled={scanDisabled}
            style={({ pressed }) => [
              styles.navButton,
              styles.navButtonRight,
              pressed && !scanDisabled ? styles.navButtonPressed : null,
              scanDisabled ? styles.navButtonDisabled : null,
            ]}
          >
            <Text style={styles.navButtonText} maxFontSizeMultiplier={1.2}>Scan</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingBottom: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: LUXURY.colors.hairline,
    backgroundColor: LUXURY.colors.ivory,
    zIndex: 10,
    elevation: 4,
  },
  // Capped to the shared content column on regular widths; inert on phones.
  topRow: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    position: 'relative',
    paddingHorizontal: SPACING.xl,
    gap: SPACING.sm,
  },
  navButton: {
    minHeight: 44,
    minWidth: 52,
    justifyContent: 'center',
  },
  navButtonLeft: {
    alignItems: 'flex-start',
  },
  navButtonRight: {
    alignItems: 'flex-end',
  },
  navButtonPressed: {
    opacity: 0.72,
  },
  navButtonDisabled: {
    opacity: 0.38,
  },
  navButtonText: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.plum,
    letterSpacing: 1.4,
  },
  avatarWrap: {
    flexShrink: 0,
  },
  stylistText: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  stylistName: {
    ...LUXURY.typography.bodyStrong,
    fontSize: 14,
    color: LUXURY.colors.ink,
    flexShrink: 1,
  },
  stylistGreeting: {
    ...LUXURY.typography.caption,
    fontSize: 11,
    color: LUXURY.colors.graphite,
    marginTop: 2,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: LUXURY.colors.borderStrong,
    flexShrink: 0,
  },
  statusDotActive: {
    backgroundColor: LUXURY.colors.success,
  },
  statusDotThinking: {
    backgroundColor: LUXURY.colors.gold,
  },
  badge: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: LUXURY.colors.gold,
    backgroundColor: 'rgba(198, 161, 91, 0.10)',
  },
  badgeText: {
    ...LUXURY.typography.caption,
    fontSize: 9,
    fontWeight: '600',
    letterSpacing: 2.2,
    color: LUXURY.colors.goldText,
  },
});
