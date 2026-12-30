import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  StyleSheet,
  View,
} from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { StyleChatHeader, useStyleChatHomeBackHandler } from '../../components/style-chat/StyleChatHeader';
import { StyleChatSessionList } from '../../components/style-chat/StyleChatSessionList';
import { GenderStylingContextPrompt } from '../../components/style-chat/GenderStylingContextPrompt';
import { LuxuryScreen, PrivacyFooter } from '../../components/luxury';
import { LUXURY } from '../../constants/theme';
import { useStyleChatSessions } from '../../hooks/useStyleChatSessions';
import { useGenderStylingContext } from '../../hooks/useGenderStylingContext';
import { getStyleChatHandoffContext, scanConversationTicket, bindScanConversation } from '../../services/style-chat/styleChatHandoffContext';
import { discardAttachmentHandoff, peekAttachmentHandoff } from '../../services/style-chat/styleChatAttachmentStore';
import { hasEliseComposerSeed } from '../../services/style-chat/eliseComposerSeed';
import {
  bindEliseProductStylingHandoff,
  hasPendingEliseProductStylingHandoff,
} from '../../services/style-chat/eliseProductStylingHandoff';
import { currentActorScopeKey } from '../../services/actorScope';
import {
  createStyleChatSessionLaunchGuard,
  launchStyleChatSession,
} from '../../services/style-chat/sessionLaunchGuard';
import type { StyleChatSession } from '../../services/style-chat/types';
import { removeEliseVtoOfferBindingsForSession } from '../../services/style-chat/eliseVtoOfferBindings';

/** Whether Elise was opened about a scan, a product or a look that is still waiting for her. */
function openedAboutSomething(): boolean {
  const actorKey = currentActorScopeKey();
  return Boolean(getStyleChatHandoffContext())
    || Boolean(scanConversationTicket(actorKey))
    || hasPendingEliseProductStylingHandoff(actorKey)
    || hasEliseComposerSeed(actorKey)
    || Boolean(peekAttachmentHandoff());
}

export default function StyleChatIndexScreen() {
  const isDeleteDialogOpenRef = useRef(false);
  const handoffAutoStartAttemptedRef = useRef(false);
  const sessionLaunchGuardRef = useRef<ReturnType<typeof createStyleChatSessionLaunchGuard> | null>(null);
  if (!sessionLaunchGuardRef.current) {
    sessionLaunchGuardRef.current = createStyleChatSessionLaunchGuard();
  }
  // Read once, on opening: the first-use question, a slow connection or a failed
  // start can hold the customer here, and Back must then return to the scan (and any
  // try-on running in it) instead of Home.
  // After a conversation is deleted, that conversation passes it on instead.
  const params = useLocalSearchParams<{ returnToOrigin?: string }>();
  const [returnToOrigin] = useState(() => params.returnToOrigin === '1' || openedAboutSomething());
  useStyleChatHomeBackHandler(isDeleteDialogOpenRef, returnToOrigin);

  // Left without opening a conversation: the waiting look, outfit or closet piece must
  // not attach itself to an unrelated conversation later.
  const [waitingAttachment] = useState(peekAttachmentHandoff);
  const openedConversationRef = useRef(false);
  useEffect(() => () => {
    if (waitingAttachment && !openedConversationRef.current) discardAttachmentHandoff(waitingAttachment);
  }, [waitingAttachment]);

  const { sessions, loading, error, createSession, deleteSession } = useStyleChatSessions();
  const [isCreating, setIsCreating] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const genderContext = useGenderStylingContext();
  // Blocking only until hydration resolves one way or the other; a hydrate
  // failure fails OPEN (proceeds to normal Elise entry) rather than trapping
  // the user behind a preference the backend couldn't load.
  const genderGateLoading =
    genderContext.isLoading && !genderContext.hasHydrated && !genderContext.error;
  const showGenderGate = genderContext.needsFirstUseAnswer;

  useFocusEffect(
    useCallback(() => {
      sessionLaunchGuardRef.current?.resetOnFocus();
      setIsCreating(false);
      setLaunchError(null);
    }, []),
  );

  /** Over the list: Back comes to the list first, and from there to where Elise was opened. */
  const openFromList = useCallback((sessionId: string) => {
    openedConversationRef.current = true;
    router.push(returnToOrigin ? `/style-chat/${sessionId}?returnToOrigin=1` : `/style-chat/${sessionId}`);
  }, [returnToOrigin]);

  const handleNewSession = useCallback(async (options?: { bindProductHandoff?: boolean; scanTicket?: object; returnToOrigin?: boolean }) => {
    const guard = sessionLaunchGuardRef.current;
    if (!guard) return;
    setIsCreating(true);
    setLaunchError(null);
    const result = await launchStyleChatSession({
      guard,
      createSession,
      navigate: (sessionId) => {
        // VTO 2.1: a waiting "Style with my wardrobe" product is pinned to the
        // conversation created FOR it (same actor, after the launch guard's
        // actor check), never to a conversation the customer opens by hand.
        if (options?.scanTicket) bindScanConversation(currentActorScopeKey(), options.scanTicket, sessionId);
        if (options?.bindProductHandoff) {
          bindEliseProductStylingHandoff({ actorKey: currentActorScopeKey(), sessionId });
        }
        if (options?.returnToOrigin) {
          openedConversationRef.current = true;
          // Opened about a scan or a look: take this list's place, so Back returns
          // to where the customer came from.
          router.replace(`/style-chat/${sessionId}?returnToOrigin=1`);
          return;
        }
        openFromList(sessionId);
      },
    });
    if (result.status === 'ignored') return;
    if (result.status === 'failed') {
      setLaunchError("We couldn't start a conversation. Please try again.");
    }
    if (result.status !== 'navigated') setIsCreating(false);
  }, [createSession, openFromList]);

  useEffect(() => {
    if (
      handoffAutoStartAttemptedRef.current ||
      loading ||
      isCreating ||
      error ||
      genderGateLoading ||
      showGenderGate
    ) {
      return;
    }
    const handoff = getStyleChatHandoffContext();
    handoffAutoStartAttemptedRef.current = true;
    // A composer seed (e.g. "Style with Elise" from a try-on look) also opens a
    // fresh conversation; the seed itself is only placed in its composer.
    // VTO 2.1: a waiting "Style with my wardrobe" product opens a fresh
    // conversation and is bound to it.
    const scanTicket = scanConversationTicket(currentActorScopeKey());
    if (scanTicket) {
      void handleNewSession({ scanTicket, returnToOrigin: true });
      return;
    }
    if (hasPendingEliseProductStylingHandoff(currentActorScopeKey())) {
      void handleNewSession({ bindProductHandoff: true, returnToOrigin: true });
      return;
    }
    if (!handoff && !hasEliseComposerSeed(currentActorScopeKey())) return;
    void handleNewSession({ returnToOrigin: true });
  }, [error, handleNewSession, isCreating, loading, genderGateLoading, showGenderGate]);

  const handleDeleteSession = (session: StyleChatSession) => {
    const clearDialog = () => { isDeleteDialogOpenRef.current = false; };
    isDeleteDialogOpenRef.current = true;
    Alert.alert(
      'Delete this conversation?',
      'This will remove the conversation and its messages. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel', onPress: clearDialog },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            clearDialog();
            try {
              await deleteSession(session.id);
              // Its Try It On offers are gone with it; drop their device-local
              // bindings too. Best-effort, and never the Closet candidates.
              void removeEliseVtoOfferBindingsForSession(session.id);
            } catch {
              Alert.alert(
                'Could not delete conversation',
                "We couldn't delete the conversation right now. Please try again.",
              );
            }
          },
        },
      ],
      { cancelable: true, onDismiss: clearDialog },
    );
  };

  return (
    <LuxuryScreen
      testID="style-chat-screen"
      scrollable={false}
      safeArea={false}
      backgroundColor={LUXURY.colors.ivory}
      accessibilityLabel="Elise conversations"
    >
      <StatusBar style="dark" />
      <StyleChatHeader />
      <View style={styles.listWrap}>
        {genderGateLoading ? null : showGenderGate ? (
          <GenderStylingContextPrompt
            onSelect={(value) => { void genderContext.save(value); }}
            saving={genderContext.isLoading}
            error={genderContext.error}
          />
        ) : (
          <StyleChatSessionList
            sessions={sessions}
            loading={loading}
            error={launchError ?? error}
            onNewSession={() => { void handleNewSession(); }}
            onSelectSession={session => openFromList(session.id)}
            onDeleteSession={handleDeleteSession}
            newSessionDisabled={isCreating}
          />
        )}
      </View>
      <PrivacyFooter
        onPrivacyPress={() => void Linking.openURL('https://kscan.app/legal/privacy')}
        onDataPress={() => void Linking.openURL('https://kscan.app/legal/delete-account')}
      />
    </LuxuryScreen>
  );
}

const styles = StyleSheet.create({
  listWrap: {
    flex: 1,
    backgroundColor: LUXURY.colors.ivory,
  },
});
