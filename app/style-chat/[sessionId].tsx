import { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import {
  Alert,
  View,
  Text,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Keyboard,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { CONTENT_MAX_WIDTH, CONVERSATION_MAX_WIDTH } from '../../services/responsiveLayout';
import { useResponsiveLayout } from '../../hooks/useResponsiveLayout';
import { STYLE_CHAT_COPY } from '../../constants/styleChat';
import { ELISE_COMPLETE_THE_LOOK_COPY, ELISE_IDENTITY, STYLE_MEMORY_COPY } from '../../constants/elise';
import {
  COMPLETE_THE_LOOK_PROMPT,
  shouldOfferCompleteTheLook,
} from '../../services/style-chat/eliseCompleteTheLookEntry';
import {
  StyleChatHeader,
  useStyleChatHomeBackHandler,
} from '../../components/style-chat/StyleChatHeader';
import { StyleChatBubble } from '../../components/style-chat/StyleChatBubble';
// Build 34 / K+ Wardrobe Concierge -- staged wait copy for a wardrobe turn.
import { ConciergeProgressCopy } from '../../components/concierge/ConciergeProgressCopy';
import { shouldShowConciergeProgress } from '../../services/concierge/conciergeProgress';
import { ELISE_COMPLETE_THE_LOOK_V1, ELISE_CONCIERGE_V1 } from '../../constants/featureFlags';
import { useKPlusEntitlement } from '../../hooks/useKPlusEntitlement';
import { StyleChatInput } from '../../components/style-chat/StyleChatInput';
import {
  StyleChatThinkingIndicator,
  STYLE_CHAT_THINKING_COPY_STYLES,
} from '../../components/style-chat/StyleChatThinkingIndicator';
import { StyleChatContextPreview } from '../../components/style-chat/StyleChatContextPreview';
import { StyleChatSignatureStyleCard } from '../../components/style-chat/StyleChatSignatureStyleCard';
import { useStyleChat } from '../../hooks/useStyleChat';
import { useGenderStylingContext } from '../../hooks/useGenderStylingContext';
import { getFriendlyStyleChatError } from '../../services/style-chat/styleChatErrors';
import { deleteStyleChatSession } from '../../services/style-chat/styleChatRepository';
import { removeEliseVtoOfferBindingsForSession } from '../../services/style-chat/eliseVtoOfferBindings';
import { prepareEliseVtoOffer } from '../../services/style-chat/eliseVtoUploadSource';
import type { StyleChatUiBlock } from '../../services/style-chat/types';
import {
  getStyleChatHandoffContext,
  claimScanConversation,
  clearStyleChatHandoffContext,
} from '../../services/style-chat/styleChatHandoffContext';
import type { StyleChatMessage } from '../../services/style-chat/types';
import { useAuthSession } from '../../contexts/AuthSessionContext';
import { captureActorScope, currentActorScopeKey, isActorScopeCurrent } from '../../services/actorScope';
import { takeEliseComposerSeed } from '../../services/style-chat/eliseComposerSeed';
import {
  buildEliseProductAnchorContext,
  claimEliseProductStylingHandoff,
  ELISE_STYLE_WITH_MY_WARDROBE_PROMPT,
  type EliseProductAnchor,
} from '../../services/style-chat/eliseProductStylingHandoff';
import { useEliseVto21SendContext } from '../../hooks/useEliseVto21';
import { useEliseVisualContext } from '../../hooks/useEliseVisualContext';
import { EliseVisualContextBar } from '../../components/style-chat/EliseVisualContextBar';
import { EliseVisualSourceMenu } from '../../components/style-chat/EliseVisualSourceMenu';
import { useSignatureStylePreferences } from '../../hooks/useSignatureStylePreferences';
import { useWeatherStyling } from '../../hooks/useWeatherStyling';
import { StyleChatWeatherPrompt, StyleChatWeatherChip } from '../../components/style-chat/StyleChatWeatherPrompt';
import { WEATHER_COPY } from '../../constants/weatherStyling';
import {
  buildSignatureStyleSummaryText,
  getSignatureStyleProfileSummary,
  resetLocalSignatureStyleProfile,
  type LocalSignatureStyleProfileSummary,
} from '../../services/signature-style/localSignatureStyleProfile';
import { SIGNATURE_STYLE_ENABLED } from '../../services/signature-style/localSignatureStyleFeedbackStore';
import { buildSignatureStyleContext } from '../../services/signature-style/signatureStyleContext';
import { AI_STYLIST_UI_ENABLED, ELISE_LEGACY_PHOTO_INTAKE_ENABLED, ELISE_VISUAL_ATTACHMENTS_V1_ENABLED, STYLECHAT_ATTACHMENTS_ENABLED } from '../../constants/featureFlags';
import { useFeatureFreeze } from '../../hooks/useFeatureFreeze';
import { useStylistIdentity } from '../../hooks/useStylistIdentity';
import { matchOccasionFromText } from '../../types/fashionReasoning';
import { StyleChatAttachmentBar } from '../../components/style-chat/StyleChatAttachmentBar';
import { StyleChatPhotoIntake } from '../../components/style-chat/StyleChatPhotoIntake';
import { useStyleChatAttachments } from '../../hooks/useStyleChatAttachments';
import {
  getDraftComposerText,
  setDraftComposerText,
  clearDraftAttachments,
} from '../../services/style-chat/styleChatAttachmentStore';
import {
  persistStyleChatDraft,
  readStyleChatDraft,
} from '../../services/style-chat/styleChatDraftPersistence';
import { stopAvatarSpeechPlayback } from '../../services/avatarSpeech';
import { getAvatarSpeechState } from '../../stores/avatarSpeechStore';
import {
  planEliseSpeechInterruption,
  type EliseSpeechInterruptionTrigger,
} from '../../services/style-chat/eliseSpeechInterruption';
import { selectionTick } from '../../services/haptics';
import { getStyleChatComposerControls } from '../../services/style-chat/styleChatComposerControls';

export default function StyleChatSessionScreen() {
  const isDeleteDialogOpenRef = useRef(false);
  const visualSourceMenuOpenRef = useRef(false);
  const { sessionId, returnToOrigin } = useLocalSearchParams<{ sessionId: string; returnToOrigin?: string }>();
  useStyleChatHomeBackHandler(isDeleteDialogOpenRef, returnToOrigin === '1');
  const stableSessionId = sessionId ?? '';
  const { user } = useAuthSession();
  const { identity } = useStylistIdentity();
  const stylistDisplayName = identity.displayName;
  // Style Memory Phase 0 local feedback key. StyleChat is auth-only, so this is
  // populated whenever messages exist; null hides the local feedback UI.
  const userKey = user ? `user:${user.id}` : null;
  const actorKey = userKey;
  const { preferences: signatureStylePreferences, updatePreferences: updateSignatureStylePreferences } =
    useSignatureStylePreferences({ userKey });
  const weather = useWeatherStyling(sessionId ?? '');
  // Fix #5 — already hydrated by the time a session screen mounts (the
  // /style-chat index screen gates entry on this same hook's first-use card).
  const genderStylingContext = useGenderStylingContext();
  // Phase 2: build a data-only Style Memory context per send. Reads the local profile
  // fresh each time and self-gates on EXPO_PUBLIC_STYLE_DNA_CONTEXT_ENABLED + the
  // >=3-signal threshold (returns null otherwise). Reading fresh means a reset — which
  // clears local feedback — immediately produces a neutral request with no memoized ctx.
  const getSignatureStyleContext = useCallback(async () => {
    if (!userKey) return null;
    try {
      const summary = await getSignatureStyleProfileSummary({ userKey });
      return buildSignatureStyleContext(summary);
    } catch {
      return null;
    }
  }, [userKey]);

  const [handoffContext, setHandoffContext] = useState(() => getStyleChatHandoffContext());
  const [composerText, setComposerTextState] = useState(() => getDraftComposerText(stableSessionId, actorKey));
  /**
   * The message text of the send currently in flight, for the Concierge wait
   * copy only. Cleared on every actor/session change alongside the rest of the
   * per-conversation state, so one conversation's wait copy can never be chosen
   * from another conversation's question.
   */
  const [sentMessageText, setSentMessageText] = useState('');
  const kPlusEntitlement = useKPlusEntitlement();
  const [visualSourceMenuVisible, setVisualSourceMenuVisible] = useState(false);

  useEffect(() => {
    const inMemory = getDraftComposerText(stableSessionId, actorKey);
    setComposerTextState(inMemory);
    // CONVERGENCE #282 + #284. The in-flight message belongs to the
    // conversation it was sent from. Clearing it here is what stops a wardrobe
    // question asked in one session (or by a previous account) choosing the
    // wait copy shown in the next. It runs UNCONDITIONALLY, before the draft
    // recovery below can return early: a conversation that already has a
    // composer draft in memory must still drop the previous conversation's
    // wait copy.
    setSentMessageText('');
    // Memory is authoritative while the app is alive; the durable copy is only
    // consulted when it has nothing — i.e. after a crash, force-quit or cold
    // start. Gated on the actor scope so a late read cannot restore a departed
    // actor's words into the arriving actor's composer.
    if (inMemory || !user?.id) return;
    let cancelled = false;
    const scope = captureActorScope();
    void readStyleChatDraft({ actorId: user.id, sessionId: stableSessionId })
      .then((recovered) => {
        if (cancelled || !recovered || !isActorScopeCurrent(scope)) return;
        // Never clobber something typed while the read was in flight.
        if (getDraftComposerText(stableSessionId, actorKey)) return;
        setDraftComposerText(stableSessionId, recovered, actorKey);
        setComposerTextState(recovered);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [stableSessionId, actorKey, user?.id]);

  // Reaching for the composer silences Elise. Interrupting is an intentional
  // user action, not a failure: the reply text is untouched, no error state is
  // entered, and the single acknowledgement comes only when speech was actually
  // audible for THIS actor and session — never as a buzz per keystroke.
  const interruptSpeech = useCallback(
    (trigger: EliseSpeechInterruptionTrigger, isComposerEmpty?: boolean) => {
      const scope = {
        actorId: user?.id ?? null,
        sessionId: stableSessionId,
        avatarId: identity.avatarId,
      };
      const plan = planEliseSpeechInterruption({
        trigger,
        state: getAvatarSpeechState(),
        scope,
        isComposerEmpty,
      });
      if (!plan.interrupt || !scope.actorId) return;
      void stopAvatarSpeechPlayback({
        actorId: scope.actorId,
        sessionId: scope.sessionId,
        avatarId: scope.avatarId,
      });
      if (plan.confirm) selectionTick();
    },
    [stableSessionId, user?.id, identity.avatarId],
  );

  const setComposerText = useCallback(
    (next: string) => {
      setComposerTextState(next);
      setDraftComposerText(stableSessionId, next, actorKey);
      // Best-effort mirror for crash/force-quit recovery. Never awaited into a
      // keystroke: a storage failure loses the recovery copy, not the character.
      void persistStyleChatDraft({
        actorId: user?.id ?? null,
        sessionId: stableSessionId,
        text: next,
      });
      interruptSpeech('typing', next.trim().length === 0);
    },
    [stableSessionId, actorKey, user?.id, interruptSpeech],
  );

  // A composer seed (VTO 2.1 "Style with Elise") goes into an EMPTY composer
  // only, once, for the actor that set it. It is never sent: the customer
  // edits, sends or discards it. A typed or recovered draft always wins.
  useEffect(() => {
    if (getDraftComposerText(stableSessionId, actorKey)) return;
    const scan = claimScanConversation(currentActorScopeKey(), stableSessionId);
    if (scan) {
      setHandoffContext(scan.context);
      setComposerText(scan.text);
      return;
    }
    const seed = takeEliseComposerSeed(currentActorScopeKey());
    if (seed) setComposerText(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per conversation
  }, [stableSessionId]);

  // VTO 2.1 "Style with my wardrobe": the product bound to THIS conversation
  // for THIS actor, taken once. Another conversation or actor gets nothing.
  // The editable request goes into an EMPTY composer only (a draft wins) and
  // is never sent: no request, quota or model call happens until the
  // customer taps send. Held in screen state; gone when the screen unmounts.
  const [productAnchor, setProductAnchor] = useState<EliseProductAnchor | null>(null);
  useEffect(() => {
    const anchor = claimEliseProductStylingHandoff({ actorKey: currentActorScopeKey(), sessionId: stableSessionId });
    setProductAnchor(anchor);
    if (anchor && !getDraftComposerText(stableSessionId, actorKey)) {
      setComposerText(ELISE_STYLE_WITH_MY_WARDROBE_PROMPT);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per conversation
  }, [stableSessionId]);
  // An account change drops the anchor: it belonged to the previous actor.
  const anchorActorRef = useRef(currentActorScopeKey());
  useEffect(() => {
    if (anchorActorRef.current !== currentActorScopeKey()) {
      setProductAnchor(null);
      setHandoffContext(null);
      anchorActorRef.current = currentActorScopeKey();
    }
  }, [user?.id]);

  // VTO 2.1 seam: the conversation hook stays VTO-free; this callback gives it
  // each send's Wardrobe Gap / Replacement context (journeys default OFF).
  const getVto21SendContext = useEliseVto21SendContext(productAnchor);

  // "Ask Elise again": back into an EMPTY composer only. Never sends.
  const prefillComposer = useCallback((text: string) => {
    if (getDraftComposerText(stableSessionId, actorKey)) return;
    setComposerText(text);
  }, [stableSessionId, actorKey, setComposerText]);

  // Consume handoff context on mount and clear it when leaving the session.
  useEffect(() => {
    const ctx = getStyleChatHandoffContext();
    if (ctx) {
      setHandoffContext(ctx);
    }
    return () => {
      clearStyleChatHandoffContext();
    };
  }, []);

  const {
    collection,
    entries: visualContextEntries,
    isProcessing: visualContextProcessing,
    hasReadyEntry,
    hasBlockedEntry,
    remainingSlots,
    fashionContextV2: visualFashionContext,
    getRemainingCapacity,
    startScan,
    startUpload,
    remove: removeVisualContextEntry,
    retry: retryVisualContextEntry,
    setFocusedEntry,
    clear: clearVisualContext,
    uploadUnavailableReason,
  } = useEliseVisualContext(stableSessionId, actorKey);

  const activeContextForGeneration = useMemo(() => {
    const readyEntries = visualContextEntries
      .filter((entry) => entry.status === 'ready')
      .sort((left, right) => left.order - right.order);
    if (readyEntries.length > 0) {
      const focusedReadyEntry = readyEntries.find(
        (entry) => entry.id === collection?.focusedEntryId,
      ) ?? null;
      const sourceEntry = focusedReadyEntry ?? readyEntries[0];
      const source: 'camera' | 'upload' = sourceEntry.source === 'scan' ? 'camera' : 'upload';
      return {
        source,
        visualCollection: {
          evidence: readyEntries.map((entry) => ({
            id: entry.id,
            order: entry.order,
            source: entry.source,
            title: entry.title,
            summary: entry.summary ?? null,
            category: entry.category ?? null,
            colors: entry.colors ?? null,
            materials: entry.materials ?? null,
            silhouette: entry.silhouette ?? null,
            styleAttributes: entry.styleAttributes ?? null,
            brand: entry.brand ?? null,
            confidence: entry.confidence ?? null,
          })),
          ...(focusedReadyEntry ? { focusEvidenceId: focusedReadyEntry.id } : {}),
        },
      };
    }
    if (productAnchor) return buildEliseProductAnchorContext(productAnchor);
    return handoffContext ?? null;
  }, [visualContextEntries, collection?.focusedEntryId, handoffContext, productAnchor]);

  const {
    session,
    messages,
    loadingSession,
    loadingMessages,
    isSending,
    error,
    canSend,
    sendMessage,
    retryLastMessage,
    clearError,
  } = useStyleChat(sessionId ?? '', {
    getWeatherLocation: weather.getWeatherLocation,
    getSignatureStyleContext,
    activeContext: activeContextForGeneration,
    genderStylingContext: genderStylingContext.value,
    getVto21SendContext,
  });

  const [isDeleting, setIsDeleting] = useState(false);
  const [signatureStyleSummary, setSignatureStyleSummary] = useState<LocalSignatureStyleProfileSummary | null>(null);
  const [isLoadingSignatureStyle, setIsLoadingSignatureStyle] = useState(false);
  const [isResettingSignatureStyle, setIsResettingSignatureStyle] = useState(false);
  const [signatureStyleRefreshTick, setSignatureStyleRefreshTick] = useState(0);
  const listRef = useRef<FlatList<StyleChatMessage>>(null);
  const insets = useSafeAreaInsets();
  // Vertical compaction is for genuinely short windows (phone landscape) only.
  // An iPad in landscape is wider than tall but keeps 744-1024pt of height, so
  // keying this on width > height squeezed the conversation for no reason.
  const { isCompactHeight: isLandscape } = useResponsiveLayout();
  const horizontalSafePadding = {
    paddingLeft: Math.max(SPACING.xl, insets.left),
    paddingRight: Math.max(SPACING.xl, insets.right),
  };

  useEffect(() => {
    let cancelled = false;

    if (!SIGNATURE_STYLE_ENABLED || !userKey) {
      setSignatureStyleSummary(null);
      setIsLoadingSignatureStyle(false);
      return () => {
        cancelled = true;
      };
    }

    setIsLoadingSignatureStyle(true);
    void (async () => {
      try {
        const nextSummary = await getSignatureStyleProfileSummary({ userKey });
        if (!cancelled) setSignatureStyleSummary(nextSummary);
      } catch {
        if (!cancelled) setSignatureStyleSummary(null);
      } finally {
        if (!cancelled) setIsLoadingSignatureStyle(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userKey, signatureStyleRefreshTick]);

  // Scroll to bottom when messages arrive or update
  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 50);
    }
  }, [messages.length]);

  const handleDeleteSession = () => {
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
            if (!sessionId) return;
            setIsDeleting(true);
            try {
              await deleteStyleChatSession(sessionId);
              void removeEliseVtoOfferBindingsForSession(sessionId);
              clearVisualContext();
              clearDraftAttachments(sessionId, { actorKey });
              // The list has to know too, or Back from it goes Home and closes the
              // scan result (and a try-on running in it) this was opened from.
              router.replace(returnToOrigin === '1' ? '/style-chat?returnToOrigin=1' : '/style-chat');
            } catch (err: unknown) {
              console.error('Delete StyleChat session failed', err);
              setIsDeleting(false);
              Alert.alert(
                'Could not delete conversation',
                "We couldn't update this chat right now. Please try again.",
              );
            }
          },
        },
      ],
      { cancelable: true, onDismiss: clearDialog },
    );
  };

  const refreshSignatureStyleSummary = () => {
    setSignatureStyleRefreshTick((value) => value + 1);
  };

  const handleResetSignatureStyle = () => {
    if (!userKey || !signatureStyleSummary || signatureStyleSummary.totalSignals === 0 || isResettingSignatureStyle) {
      return;
    }
    Alert.alert(
      STYLE_MEMORY_COPY.resetAlertTitle,
      STYLE_MEMORY_COPY.resetAlertMessage,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            setIsResettingSignatureStyle(true);
            try {
              await resetLocalSignatureStyleProfile(userKey);
              refreshSignatureStyleSummary();
            } catch {
              Alert.alert(
                STYLE_MEMORY_COPY.resetErrorAlertTitle,
                STYLE_MEMORY_COPY.resetErrorAlertMessage,
              );
            } finally {
              setIsResettingSignatureStyle(false);
            }
          },
        },
      ],
    );
  };

  const isLoading = loadingSession || loadingMessages;

  const handleDismissFeedbackEducation = useCallback(() => {
    void updateSignatureStylePreferences({ feedbackEducationDismissed: true }).catch(() => {
      // Keep education visible when local persistence fails; avoid a false dismissal.
    });
  }, [updateSignatureStylePreferences]);

  const renderMessage = ({ item, index }: { item: StyleChatMessage; index: number }) => (
    <StyleChatBubble
      message={item}
      userKey={userKey}
      learnFromFeedback={signatureStylePreferences.learnFromFeedback}
      showFeedbackControls={signatureStylePreferences.showFeedbackControls}
      feedbackEducationDismissed={signatureStylePreferences.feedbackEducationDismissed}
      onDismissFeedbackEducation={handleDismissFeedbackEducation}
      onFeedbackMenuOpened={() => {
        listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0 });
      }}
      onSignatureStyleFeedbackSaved={refreshSignatureStyleSummary}
      onPrefillComposer={prefillComposer}
    />
  );

  const ListEmpty = isLoading ? (
    <View style={styles.centred}>
      <ActivityIndicator size="small" color={LUXURY.colors.plum} />
      <Text style={styles.statusText}>Loading conversation…</Text>
    </View>
  ) : (
    <View testID="style-chat-empty-state" style={styles.centred}>
      <Text style={styles.emptyTitle}>Meet {stylistDisplayName}</Text>
      <Text style={styles.emptyText}>
        Ask what to wear, how to style a piece, or what goes with something you scanned. Pieces in your Closet make the advice more personal.
      </Text>
    </View>
  );

  /**
   * Build 34 / K+ Wardrobe Concierge -- which wait copy this turn earns.
   *
   * A Concierge turn does real work before generation even starts (entitlement,
   * Closet census, retrieval across several stores, deterministic scoring), and
   * a single unchanging spinner over that window reads as "stuck" rather than
   * "thinking".
   *
   * The staged copy is shown only when the client has POSITIVE grounds to
   * expect a wardrobe turn -- capability on, entitlement active, and a message
   * that reads as a question about their own wardrobe. It is a necessary
   * condition, never a sufficient one: the server may still decline the
   * wardrobe path, and when it does the answer simply arrives with no Closet
   * evidence. No stage ever claims a RESULT, so neither outcome makes any line
   * of it untrue. See services/concierge/conciergeProgress.ts.
   *
   * `sentMessageText` is the message actually SENT, captured at send time --
   * not the composer, which the customer may already have started retyping.
   */
  const useConciergeWaitCopy =
    isSending &&
    shouldShowConciergeProgress({
      conciergeEnabled: ELISE_CONCIERGE_V1,
      kPlusActive: kPlusEntitlement.isActive,
      message: sentMessageText,
    });

  /**
   * CONVERGENCE #282 + #284. ONE indicator, two vocabularies.
   *
   * #282 replaced the inline thinking row with StyleChatThinkingIndicator,
   * which owns the pulsing dots, the Reduce Motion fallback and the honest
   * "taking longer" escalation. #284 added the Concierge's staged wait copy,
   * explicitly designed to render inside the chat screen's existing thinking
   * container so that a Concierge wait and an ordinary Elise wait are the same
   * object with different words.
   *
   * Both hold: the Elise container stays, and the Concierge copy occupies its
   * copy slot when the wait is a wardrobe one. Neither implementation was taken
   * wholesale, and there is no second indicator to drift.
   */
  const ThinkingIndicator = isSending ? (
    <StyleChatThinkingIndicator
      stylistDisplayName={stylistDisplayName}
      copySlot={useConciergeWaitCopy ? (
        <ConciergeProgressCopy
          containerStyle={STYLE_CHAT_THINKING_COPY_STYLES.container}
          titleStyle={STYLE_CHAT_THINKING_COPY_STYLES.title}
          subtitleStyle={STYLE_CHAT_THINKING_COPY_STYLES.subtitle}
        />
      ) : undefined}
    />
  ) : null;

  const isLimitNotice = error === STYLE_CHAT_COPY.systemLimitNotice
    || error === STYLE_CHAT_COPY.burstLimitNotice;
  const friendlyError = getFriendlyStyleChatError(error);
  const ErrorBanner = error ? (
    <View
      testID="style-chat-error-state"
      style={[styles.errorBanner, isLimitNotice ? styles.limitBanner : null]}
      accessibilityRole="alert"
    >
      <Text style={[styles.errorText, isLimitNotice ? styles.limitText : null]}>{friendlyError}</Text>
      {!isLimitNotice ? (
        <Pressable
          onPress={() => { clearError(); retryLastMessage(); }}
          style={styles.retryLink}
          accessibilityRole="button"
          accessibilityLabel="Retry"
          accessibilityHint="Resend the last message"
        >
          <Text style={styles.retryLinkText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  ) : null;

  const ContextPreviewHeader = handoffContext && !hasReadyEntry ? (
    <StyleChatContextPreview
      context={handoffContext}
      onDismiss={() => setHandoffContext(null)}
    />
  ) : null;

  const signatureStyleSummaryText = signatureStyleSummary ? buildSignatureStyleSummaryText(signatureStyleSummary) : null;

  // StyleChat → visual stylist bridge. Passes ONLY the latest user message as
  // a contextHint (never chat history); a conservative local matcher may
  // preselect an occasion, and the raw hint lands in the optional note field.
  // No outfit generation happens inside the chat response.
  const { isFeatureEnabled: isStylistFeatureEnabled } = useFeatureFreeze();
  // Phase 2 Closet attachments + Elise visual attachment composer.
  // ELISE_VISUAL_ATTACHMENTS_V1_ENABLED enables the unified composer control
  // (camera/gallery/item pickers → V2). STYLECHAT_ATTACHMENTS_ENABLED remains
  // the subordinate Closet-attachment capability under aiStylist.
  const attachmentsEnabled =
    (ELISE_VISUAL_ATTACHMENTS_V1_ENABLED ||
      (AI_STYLIST_UI_ENABLED && STYLECHAT_ATTACHMENTS_ENABLED)) &&
    (ELISE_VISUAL_ATTACHMENTS_V1_ENABLED || isStylistFeatureEnabled('aiStylist'));
  const visualAttachmentsEnabled = ELISE_VISUAL_ATTACHMENTS_V1_ENABLED;
  // The LEGACY photo intake (pre-visual-attachment modal, legacy scan-identify
  // contract) requires an EXPLICIT opt-in on top of the composed flags. The
  // previous `attachmentsEnabled && !visualAttachmentsEnabled` gate failed
  // open: omitting the visual-attachments variable from a profile that enables
  // attachments would silently revive this route. Absence of a variable must
  // never activate a dormant identification path.
  const legacyPhotoIntakeEnabled =
    attachmentsEnabled && !visualAttachmentsEnabled && ELISE_LEGACY_PHOTO_INTAKE_ENABLED;
  const chatAttachments = useStyleChatAttachments(sessionId ?? '');
  const [photoIntakeVisible, setPhotoIntakeVisible] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);

  // Flag OFF: clear attachment state and discard pending async results.
  useEffect(() => {
    if (attachmentsEnabled) return;
    chatAttachments.clearAttachments({ keepText: true });
    setAttachMenuOpen(false);
    setPhotoIntakeVisible(false);
  }, [attachmentsEnabled, chatAttachments.clearAttachments]);

  const latestUserMessage = [...messages].reverse().find((message) => message.sender === 'user');
  const showStyleMeForThis = Boolean(
    AI_STYLIST_UI_ENABLED &&
    isStylistFeatureEnabled('aiStylist') &&
    latestUserMessage?.content?.trim(),
  );
  const handleStyleMeForThis = () => {
    const contextHint = String(latestUserMessage?.content ?? '').trim().slice(0, 280);
    const matchedOccasion = matchOccasionFromText(contextHint);
    const query = [
      matchedOccasion ? `occasion=${encodeURIComponent(matchedOccasion)}` : null,
      contextHint ? `note=${encodeURIComponent(contextHint)}` : null,
    ]
      .filter(Boolean)
      .join('&');
    router.push(query ? `/stylist?${query}` : '/stylist');
  };
  const StyleMeForThisChip = showStyleMeForThis ? (
    <View style={styles.styleMeWrap}>
      <Pressable
        onPress={handleStyleMeForThis}
        accessibilityRole="button"
        accessibilityLabel="Ask Elise to style this"
        style={styles.styleMeChip}
        testID="style-me-for-this"
        hitSlop={{ top: 11, bottom: 11 }}
      >
        <Text style={styles.styleMeChipText}>STYLE THIS WITH ELISE</Text>
      </Pressable>
    </View>
  ) : null;

  // Build 42 Complete the Look entry (default OFF). Pre-fills the composer
  // only; the customer decides whether to send.
  const showCompleteTheLook = shouldOfferCompleteTheLook({
    enabled: ELISE_COMPLETE_THE_LOOK_V1,
    handoffSource: handoffContext?.source ?? null,
    hasUserMessage: Boolean(latestUserMessage),
    composerText,
  });
  const CompleteTheLookChip = showCompleteTheLook ? (
    <View style={styles.styleMeWrap}>
      <Pressable
        onPress={() => setComposerText(COMPLETE_THE_LOOK_PROMPT)}
        accessibilityRole="button"
        accessibilityLabel={ELISE_COMPLETE_THE_LOOK_COPY.accessibilityLabel}
        accessibilityHint={ELISE_COMPLETE_THE_LOOK_COPY.accessibilityHint}
        style={styles.styleMeChip}
        testID="complete-the-look-chip"
        hitSlop={{ top: 11, bottom: 11 }}
      >
        <Text style={styles.styleMeChipText}>{ELISE_COMPLETE_THE_LOOK_COPY.chip}</Text>
      </Pressable>
    </View>
  ) : null;

  const composerControls = getStyleChatComposerControls({
    hasValidDraft: composerText.trim().length > 0,
    isSessionUnavailable: !stableSessionId || (!loadingSession && !session),
    isDeletingSession: isDeleting,
    isSubmitting: isSending,
    hasQueuedEvidence: visualContextEntries.some((entry) => entry.status === 'preparing'),
    hasPreparingEvidence: visualContextEntries.some((entry) => entry.status === 'analyzing'),
    hasBlockedEvidence: visualContextEntries.some((entry) => entry.status === 'blocked'),
    hasFailedEvidence: visualContextEntries.some((entry) => entry.status === 'failed'),
    hasAdditionalSendBlock:
      !canSend ||
      (attachmentsEnabled &&
        chatAttachments.hasActiveAttachments &&
        !chatAttachments.canSendWithAttachments),
  });

  const closeVisualSourceMenu = useCallback(() => {
    visualSourceMenuOpenRef.current = false;
    setVisualSourceMenuVisible(false);
  }, []);

  const openVisualSourceMenu = useCallback(() => {
    if (
      visualSourceMenuOpenRef.current ||
      !composerControls.inputEditable ||
      getRemainingCapacity() === 0
    ) {
      return;
    }
    visualSourceMenuOpenRef.current = true;
    Keyboard.dismiss();
    setVisualSourceMenuVisible(true);
  }, [composerControls.inputEditable, getRemainingCapacity]);

  const visualCollectionFull = remainingSlots === 0;
  const scanActionDisabled = visualCollectionFull || !composerControls.inputEditable;

  const ChatBody = (
    <>
      <FlatList
        ref={listRef}
        data={messages}
        extraData={[userKey, signatureStylePreferences.learnFromFeedback, signatureStylePreferences.showFeedbackControls, signatureStylePreferences.feedbackEducationDismissed]}
        keyExtractor={item => item.id}
        renderItem={renderMessage}
        ListEmptyComponent={ListEmpty}
        ListHeaderComponent={ContextPreviewHeader}
        // Full disclosure belongs to scroll content: with IME + large text its
        // height must not displace the fixed composer below the viewport.
        ListFooterComponent={
          <>
            {ThinkingIndicator}
            {weather.enabled && weather.promptVisible ? (
              <StyleChatWeatherPrompt
                onUseWeather={() => { void weather.acceptWeather(); }}
                onNotNow={() => { void weather.dismissPrompt(); }}
                requesting={weather.requesting}
              />
            ) : null}
          </>
        }
        style={[styles.messageList, isLandscape ? styles.messageListLandscape : null]}
        contentContainerStyle={[
          messages.length === 0 ? styles.listContentEmpty : styles.listContent,
          isLandscape ? styles.listContentLandscape : null,
          styles.conversationColumn,
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        onContentSizeChange={() => {
          if (messages.length > 0) {
            listRef.current?.scrollToEnd({ animated: true });
          }
        }}
      />
      {/* Context, attachment and notice bars share the readable conversation
          column with the messages and composer, so on iPad they stay attached
          to the conversation instead of spanning the full window. Inert on
          phones (the column cap exceeds every phone width). */}
      <View style={styles.conversationColumn}>
        {weather.enabled && !weather.promptVisible ? (
          weather.chipState === 'active' ? (
            <StyleChatWeatherChip label={WEATHER_COPY.active} />
          ) : weather.chipState === 'denied' ? (
            <Text style={styles.weatherDenied}>{WEATHER_COPY.denied}</Text>
          ) : null
        ) : null}
        {StyleMeForThisChip}
        {CompleteTheLookChip}
        <EliseVisualContextBar
          entries={visualContextEntries}
          focusedEntryId={collection?.focusedEntryId ?? null}
          hasBlockedEntry={hasBlockedEntry}
          onRemove={removeVisualContextEntry}
          onRetry={retryVisualContextEntry}
          onFocus={setFocusedEntry}
          onClear={clearVisualContext}
          uploadUnavailableReason={uploadUnavailableReason}
        />
        {ErrorBanner}
        {attachmentsEnabled ? (
          <StyleChatAttachmentBar
            attachments={chatAttachments.attachments}
            stylistDisplayName={stylistDisplayName}
            focusedDraftId={chatAttachments.focusedDraftId}
            onAddOwnedItem={(item, scan) => chatAttachments.addOwnedItem(item, scan)}
            onAddLook={(look) => chatAttachments.addLook(look)}
            onDirectImage={(uri, source) => chatAttachments.addDirectImage(uri, source)}
            onAddDressingRoomItem={(input) => chatAttachments.addDressingRoomItem(input)}
            onAddSharedItem={(input) => chatAttachments.addSharedItem(input)}
            onUploadPhoto={legacyPhotoIntakeEnabled ? () => setPhotoIntakeVisible(true) : undefined}
            onRemove={chatAttachments.removeAttachment}
            onRetry={(draftId, items, localScans) =>
              chatAttachments.retryAttachment(draftId, items, localScans)
            }
            onSaveToCloset={(draftId) => {
              void chatAttachments.saveDirectImageToCloset(draftId).then((result) => {
                if (!result.ok) Alert.alert('Closet', result.message);
              });
            }}
            onFocus={chatAttachments.setFocusedAttachment}
            atAttachmentLimit={chatAttachments.atAttachmentLimit}
            atDirectImageLimit={chatAttachments.atDirectImageLimit}
            showAttachButton={!visualAttachmentsEnabled}
            menuOpen={visualAttachmentsEnabled ? attachMenuOpen : undefined}
            onMenuOpenChange={visualAttachmentsEnabled ? setAttachMenuOpen : undefined}
            disabled={isSending}
          />
        ) : null}
      </View>
      <View style={[styles.composerWrap, styles.conversationColumn]}>
        <StyleChatInput
          stylistDisplayName={stylistDisplayName}
          value={composerText}
          onChangeText={setComposerText}
          onComposerFocus={() => interruptSpeech('focus')}
          showAttachButton={visualAttachmentsEnabled && attachmentsEnabled}
          onAttachPress={
            visualAttachmentsEnabled && attachmentsEnabled
              ? () => setAttachMenuOpen(true)
              : undefined
          }
          onSend={async text => {
            // Recorded before the send so the wait copy is chosen from the
            // message that was actually sent, not from the composer -- which
            // the customer may already be retyping in.
            setSentMessageText(text);
            weather.markStylingIntent();
            if (attachmentsEnabled && chatAttachments.hasActiveAttachments) {
              // Send rule: attachment-bearing sends require every attachment
              // ready; pending/failed chips block the send (remove to send
              // text only). The snapshot is immutable for this operation.
              if (!chatAttachments.canSendWithAttachments) return;
              const snapshot = chatAttachments.snapshotForSend();
              // Focus must be included when present — never send without it.
              if (
                chatAttachments.focusedDraftId &&
                !snapshot.drafts.some(
                  (draft) => draft.draftId === chatAttachments.focusedDraftId,
                )
              ) {
                Alert.alert(
                  'Attachment',
                  'Elise could not access the selected image or item. Remove it or try again.',
                );
                return;
              }
              // Phase 2B.3: an image-backed message must not claim visual
              // grounding it does not have. When identities exist but none is
              // usable, the send is refused rather than quietly downgraded to a
              // text-only send whose reply the transcript would show beside a photo.
              if (snapshot.fashionContextBlockedReason) {
                Alert.alert(
                  'Attachment',
                  'Elise could not read that photo well enough to advise on it. Retry it, or remove it to send just your message.',
                );
                return;
              }
              await sendMessage(text, {
                attachments: {
                  references: snapshot.references,
                  drafts: snapshot.drafts,
                  ...(snapshot.fashionContext
                    ? { fashionContext: snapshot.fashionContext }
                    : {}),
                  // Contextual Try It On. Bound to THIS snapshot here, so the
                  // garment is correlated from what was actually sent and from
                  // whether the customer chose the focused photo themselves --
                  // never from Elise's reply.
                  ...(snapshot.fashionContext
                    ? {
                        prepareVtoOffer: async () =>
                          (await prepareEliseVtoOffer({
                            sessionId,
                            drafts: snapshot.drafts,
                            sentContext: snapshot.fashionContext,
                            focusedDraftId: snapshot.focusedDraftId,
                            focusExplicit: snapshot.focusedDraftExplicit,
                          })) as StyleChatUiBlock | null,
                      }
                    : {}),
                  onSending: () => chatAttachments.markSending(snapshot.drafts),
                  onSent: () => {
                    chatAttachments.markSent(snapshot.drafts);
                    if (hasReadyEntry) clearVisualContext();
                    setComposerText('');
                  },
                  onSendFailed: () => chatAttachments.markSendFailed(snapshot.drafts),
                },
              });
              return;
            }
            if (hasReadyEntry) {
              // Phase 2B.3: header-gallery references carry canonical identity
              // when the flag is on. It rides the same additive field as every
              // other Elise source, so there is one identity contract on the wire.
              const sent = await sendMessage(
                text,
                visualFashionContext
                  ? {
                    attachments: {
                      references: [],
                      drafts: [],
                      fashionContext: visualFashionContext,
                    },
                  }
                  : undefined,
              );
              if (!sent) return;
              // Only clear the visual context and draft after a successful send.
              clearVisualContext();
              setComposerText('');
              return;
            }
            const sent = await sendMessage(text);
            if (!sent) return;
            setComposerText('');
          }}
          inputEditable={composerControls.inputEditable}
          sendDisabled={composerControls.sendDisabled}
          sendBusy={isSending}
        />
      </View>
      {legacyPhotoIntakeEnabled ? (
        <StyleChatPhotoIntake
          visible={photoIntakeVisible}
          onClose={() => setPhotoIntakeVisible(false)}
          onAttached={(resolved, summary) => {
            const result = chatAttachments.addResolvedOwnedItem(resolved, summary, {
              isDirectImage: true,
            });
            if (!result.ok) {
              Alert.alert('Attachment', result.message);
            }
          }}
        />
      ) : null}
    </>
  );

  return (
    <View testID="style-chat-screen" style={styles.safe}>
      <StatusBar style="dark" />
      <StyleChatHeader
        showBadge={false}
        isThinking={isSending}
        sessionId={stableSessionId}
        onScanPress={openVisualSourceMenu}
        scanDisabled={scanActionDisabled}
        scanDisabledHint={
          visualCollectionFull
            ? 'Remove an image before adding another.'
            : 'This session is unavailable.'
        }
      />
      <View style={[styles.sessionMeta, styles.headerColumn, horizontalSafePadding]}>
        <Text style={styles.sessionLabel} numberOfLines={1}>
          {session?.title ?? 'SESSION'} · {sessionId?.slice(-8).toUpperCase()}
        </Text>
        <Pressable
          testID="style-chat-delete-button"
          style={({ pressed }) => [
            styles.sessionDeleteBtn,
            pressed && !isDeleting ? styles.sessionDeleteBtnPressed : null,
          ]}
          onPress={handleDeleteSession}
          disabled={isDeleting}
          accessibilityRole="button"
          accessibilityLabel="Delete this conversation"
          accessibilityHint="Permanently remove this session and its messages"
          accessibilityState={{ disabled: isDeleting, busy: isDeleting }}
          hitSlop={{ top: 8, bottom: 8, left: 12, right: 8 }}
        >
          {isDeleting ? (
            <ActivityIndicator size="small" color={LUXURY.colors.error} />
          ) : (
            <Text style={styles.sessionDeleteText} testID="style-chat-delete-confirm">Delete</Text>
          )}
        </Pressable>
      </View>
      {SIGNATURE_STYLE_ENABLED && userKey ? (
        <View style={styles.headerColumn}>
        <StyleChatSignatureStyleCard
          summary={signatureStyleSummary}
          summaryText={signatureStyleSummaryText}
          loading={isLoadingSignatureStyle}
          resetting={isResettingSignatureStyle}
          learnFromFeedback={signatureStylePreferences.learnFromFeedback}
          onReset={handleResetSignatureStyle}
        />
        </View>
      ) : null}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'padding'}
        // WP-ELISE-07. The offset is the distance from the top of the screen to
        // this view's PARENT (KeyboardAvoidingView converts the keyboard's
        // screen-space Y into the parent's coordinates). The parent is the screen
        // root: full screen, it starts at y = 0, and the in-flow StyleChatHeader
        // already spends the top safe-area inset inside it. Passing that inset here
        // counted it a second time and floated the composer that far above the
        // keyboard. (iPad windowed modes are not covered; see the test.)
        keyboardVerticalOffset={0}
      >
        {ChatBody}
      </KeyboardAvoidingView>
      <EliseVisualSourceMenu
        visible={visualSourceMenuVisible}
        onClose={closeVisualSourceMenu}
        onScan={() => startScan(composerText)}
        onUpload={startUpload}
        cameraDisabled={visualCollectionFull}
        uploadDisabled={visualCollectionFull}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: LUXURY.colors.ivory,
  },
  flex: {
    flex: 1,
    minHeight: 0,
  },
  sessionMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.xs,
    borderBottomWidth: 1,
    borderBottomColor: LUXURY.colors.hairline,
    backgroundColor: LUXURY.colors.ivory,
  },
  sessionLabel: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
    fontSize: 11,
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    paddingRight: SPACING.sm,
    letterSpacing: 1.4,
  },
  sessionDeleteBtn: {
    minHeight: 44,
    minWidth: 64,
    flexShrink: 0,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  sessionDeleteBtnPressed: {
    opacity: 0.6,
  },
  sessionDeleteText: {
    ...LUXURY.typography.caption,
    fontSize: 12,
    letterSpacing: 1.4,
    color: LUXURY.colors.error,
    fontWeight: '600',
  },
  listContent: {
    paddingTop: SPACING.xl,
    paddingBottom: SPACING.xl,
  },
  messageList: {
    flex: 1,
    minHeight: 0,
    backgroundColor: LUXURY.colors.ivory,
  },
  composerWrap: {
    flexShrink: 0,
  },
  // Session bar and Signature Style row line up with the header column on
  // regular widths; inert on phones.
  headerColumn: {
    width: '100%',
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: 'center',
  },
  // Readable conversation column: inert on phones, caps and centers messages
  // and composer on regular-width iPad windows.
  conversationColumn: {
    width: '100%',
    maxWidth: CONVERSATION_MAX_WIDTH,
    alignSelf: 'center',
  },
  styleMeWrap: {
    alignItems: 'center',
    paddingVertical: 11,
  },
  styleMeChip: {
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: LUXURY.colors.gold,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.xs,
    backgroundColor: LUXURY.colors.pearl,
  },
  styleMeChipText: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.goldText,
    letterSpacing: 1.6,
  },
  messageListLandscape: {
    minHeight: 80,
  },
  listContentLandscape: {
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.lg,
  },
  listContentEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingTop: SPACING.xl,
    paddingBottom: SPACING.xl,
  },
  centred: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.xxl,
    minHeight: 120,
  },
  emptyTitle: {
    ...LUXURY.typography.bodyStrong,
    textAlign: 'center',
    color: LUXURY.colors.ink,
    marginBottom: SPACING.sm,
  },
  emptyText: {
    ...LUXURY.typography.body,
    textAlign: 'center',
    color: LUXURY.colors.graphite,
    lineHeight: 24,
  },
  statusText: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
    marginTop: SPACING.sm,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: SPACING.xl,
    marginBottom: SPACING.sm,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: 'rgba(130, 48, 56, 0.28)',
    backgroundColor: 'rgba(130, 48, 56, 0.07)',
  },
  limitBanner: {
    borderColor: LUXURY.colors.gold,
    backgroundColor: 'rgba(198, 161, 91, 0.10)',
  },
  errorText: {
    ...LUXURY.typography.body,
    fontSize: 13,
    color: LUXURY.colors.error,
    flex: 1,
  },
  limitText: {
    color: LUXURY.colors.goldText,
  },
  retryLink: {
    marginLeft: SPACING.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  retryLinkText: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.plum,
    fontWeight: '600',
  },
  weatherDenied: {
    ...LUXURY.typography.caption,
    fontSize: 11,
    color: LUXURY.colors.stone,
    marginHorizontal: SPACING.xl,
    marginBottom: SPACING.xs,
    letterSpacing: 0.6,
  },
});
