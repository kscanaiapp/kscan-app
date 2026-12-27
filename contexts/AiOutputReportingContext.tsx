import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AI_OUTPUT_REPORT_REASONS,
  bindAiOutputReportRequest,
  createAiOutputReportSubmissionGate,
  isBoundAiOutputReportCurrent,
  submitAiOutputReport,
  type AiOutputReportReasonId,
  type AiOutputReportRequest,
  type BoundAiOutputReportRequest,
} from '../services/reportAiOutput';
import { isReportServerAccepted } from '../services/contentReports';
import { currentActorScopeKey } from '../services/actorScope';
import { useAuthSession } from './AuthSessionContext';
import { LUXURY, RADIUS, SHADOWS, SPACING } from '../constants/theme';
import { MODAL_MAX_WIDTH } from '../services/responsiveLayout';

type AiOutputReportingContextValue = {
  openAiOutputReport: (request: AiOutputReportRequest) => void;
};

type ReportState = 'form' | 'submitting' | 'success' | 'error';

const AiOutputReportingContext = createContext<AiOutputReportingContextValue | null>(null);

export function useAiOutputReporting(): AiOutputReportingContextValue {
  const value = useContext(AiOutputReportingContext);
  if (!value) {
    throw new Error('useAiOutputReporting must be used inside AiOutputReportProvider.');
  }
  return value;
}

export function AiOutputReportProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<BoundAiOutputReportRequest | null>(null);
  const [reasonId, setReasonId] = useState<AiOutputReportReasonId | null>(null);
  const [notes, setNotes] = useState('');
  const [state, setState] = useState<ReportState>('form');
  const submissionGateRef = useRef(createAiOutputReportSubmissionGate());
  // This provider is mounted ABOVE the navigator, so it never unmounts on an
  // account switch. Subscribing to the session is what makes the actor
  // transition observable here at all; the epoch-bearing key below is what
  // makes an A -> B -> A cycle observable too.
  useAuthSession();
  const actorScopeKey = currentActorScopeKey();
  // A11Y-AND-RPT-001 (Build 35 Android pre-EAS audit). React Native 0.81 draws
  // every Modal edge-to-edge on Android once edgeToEdgeEnabled=true, and this
  // sheet is anchored to the bottom with a static 12dp backdrop padding, so on a
  // 3-button navigation bar (48dp) the bottom of its last control (Cancel /
  // Done) sat under the bar, where taps go to the system. Android adds the
  // bottom safe-area inset; iOS is unchanged.
  const insets = useSafeAreaInsets();

  const clearReport = useCallback(() => {
    setRequest(null);
    setReasonId(null);
    setNotes('');
    setState('form');
  }, []);

  // ELISE-001 — an open report names a private session id and message id owned
  // by the actor who opened it. Discard it the moment the actor generation
  // changes, unconditionally: unlike close(), this must fire even mid-submit,
  // because a report that survives the boundary is exactly the defect.
  //
  // SHARED_REPORT_ACTOR_STATE_001 — the duplicate-tap lock goes with it. A
  // departed actor's request may still be in flight (it is not cancelled; it
  // finishes in the background and releases only its own gate), and it must not
  // leave the arriving actor's Submit refused.
  useEffect(() => {
    submissionGateRef.current = createAiOutputReportSubmissionGate();
    clearReport();
  }, [actorScopeKey, clearReport]);

  const close = useCallback(() => {
    if (state === 'submitting') return;
    clearReport();
  }, [clearReport, state]);

  const openAiOutputReport = useCallback((nextRequest: AiOutputReportRequest) => {
    setRequest(bindAiOutputReportRequest(nextRequest));
    setReasonId(null);
    setNotes('');
    setState('form');
  }, []);

  const submit = useCallback(async () => {
    if (!request || !reasonId) return;
    // Re-validated here as well as inside the service: pressing Submit is the
    // last moment the UI owns, and a stale binding must never reach the network.
    if (!isBoundAiOutputReportCurrent(request)) {
      clearReport();
      return;
    }

    setState('submitting');
    try {
      const attempt = await submissionGateRef.current.run(() =>
        submitAiOutputReport({ request, reasonId, notes }),
      );
      // SHARED_REPORT_ACTOR_STATE_001 — re-validate after the await, on every
      // path. If the actor generation changed while this was in flight, the
      // outcome belongs to a departed actor and the sheet now belongs to someone
      // else: mutate nothing. The epoch decides, so A -> B -> A does not revive it.
      if (!isBoundAiOutputReportCurrent(request)) return;
      if (!attempt.started) return;

      // `ok` alone is not receipt: a local-only result (no session) is `ok: true`
      // and reached nothing. Only a server-accepted report (a duplicate included)
      // may show "received for review"; everything else says it was not sent.
      setState(isReportServerAccepted(attempt.value) ? 'success' : 'error');
    } catch {
      if (!isBoundAiOutputReportCurrent(request)) return;
      setState('error');
    }
  }, [clearReport, notes, reasonId, request]);

  const retry = useCallback(() => setState('form'), []);
  const isTryOn = request?.request?.feature === 'Virtual Try-On';

  // accessibilityLiveRegion (on the outcome panels below) is Android-only and iOS
  // has no native handler for it, so when the focused Submit button is replaced by
  // the outcome VoiceOver says nothing. Announce the outcome explicitly on iOS;
  // Android keeps its live regions, so it is not announced twice.
  useEffect(() => {
    if (Platform.OS !== 'ios' || !request) return;
    if (state === 'success') {
      AccessibilityInfo.announceForAccessibility('Report sent. Your report has been received for review.');
    } else if (state === 'error') {
      AccessibilityInfo.announceForAccessibility("Report not sent. We couldn't send your report.");
    }
  }, [request, state]);

  return (
    <AiOutputReportingContext.Provider value={{ openAiOutputReport }}>
      {children}
      <Modal
        animationType="fade"
        transparent
        visible={Boolean(request)}
        onRequestClose={close}
        statusBarTranslucent
      >
        <KeyboardAvoidingView
          style={[
            styles.backdrop,
            Platform.OS === 'android' && { paddingBottom: SPACING.md + insets.bottom },
          ]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View
            style={styles.sheet}
            testID="ai-output-report-sheet"
            accessibilityViewIsModal
          >
            {state === 'success' ? (
              <View style={styles.resultContent} testID="ai-output-report-success" accessibilityLiveRegion="polite">
                <Text style={styles.eyebrow}>REPORT SENT</Text>
                <Text style={styles.title}>Thank you for helping keep K Scan AI safe.</Text>
                <Text style={styles.body}>
                  Your report has been received for review.
                </Text>
                <Pressable
                  onPress={close}
                  style={styles.primaryButton}
                  accessibilityRole="button"
                  accessibilityLabel="Done"
                  testID="ai-output-report-done"
                >
                  <Text style={styles.primaryButtonText}>Done</Text>
                </Pressable>
              </View>
            ) : state === 'error' ? (
              <View style={styles.resultContent} testID="ai-output-report-error" accessibilityLiveRegion="polite">
                <Text style={styles.eyebrow}>REPORT NOT SENT</Text>
                <Text style={styles.title}>We couldn&apos;t send your report.</Text>
                <Text style={styles.body}>
                  Your selected reason and optional note are still here. Please try again.
                </Text>
                <Pressable
                  onPress={retry}
                  style={styles.primaryButton}
                  accessibilityRole="button"
                  accessibilityLabel="Try submitting the report again"
                  testID="ai-output-report-retry"
                >
                  <Text style={styles.primaryButtonText}>Try again</Text>
                </Pressable>
                <Pressable
                  onPress={close}
                  style={styles.secondaryButton}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel reporting this response"
                >
                  <Text style={styles.secondaryButtonText}>Cancel</Text>
                </Pressable>
              </View>
            ) : (
              <ScrollView contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled">
                <View style={styles.handle} />
                <Text style={styles.eyebrow}>{isTryOn ? 'REPORT TRY-ON' : 'REPORT RESPONSE'}</Text>
                <Text style={styles.title}>What&apos;s wrong with this AI {isTryOn ? 'image' : 'response'}?</Text>
                <Text style={styles.body}>
                  Your report is sent to K Scan AI for review. Please avoid including private information.
                </Text>

                <View style={styles.reasonList} accessibilityRole="radiogroup">
                  {AI_OUTPUT_REPORT_REASONS.map((reason) => {
                    const selected = reason.id === reasonId;
                    return (
                      <Pressable
                        key={reason.id}
                        onPress={() => setReasonId(reason.id)}
                        style={[styles.reasonOption, selected ? styles.reasonOptionSelected : null]}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        accessibilityLabel={reason.label}
                        testID={`ai-output-report-reason-${reason.id}`}
                      >
                        <View style={[styles.radio, selected ? styles.radioSelected : null]}>
                          {selected ? <View style={styles.radioDot} /> : null}
                        </View>
                        <Text style={[styles.reasonText, selected ? styles.reasonTextSelected : null]}>
                          {reason.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <TextInput
                  value={notes}
                  onChangeText={setNotes}
                  editable={state !== 'submitting'}
                  placeholder="Additional context (optional)"
                  placeholderTextColor={LUXURY.colors.stone}
                  maxLength={1000}
                  multiline
                  textAlignVertical="top"
                  style={styles.notesInput}
                  accessibilityLabel="Additional report context, optional"
                  testID="ai-output-report-notes"
                />

                <Pressable
                  onPress={submit}
                  disabled={!reasonId || state === 'submitting'}
                  style={[
                    styles.primaryButton,
                    (!reasonId || state === 'submitting') ? styles.primaryButtonDisabled : null,
                  ]}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !reasonId || state === 'submitting', busy: state === 'submitting' }}
                  accessibilityLabel="Submit AI response report"
                  testID="ai-output-report-submit"
                >
                  {state === 'submitting' ? (
                    <ActivityIndicator color={LUXURY.colors.inverse} />
                  ) : (
                    <Text style={styles.primaryButtonText}>Submit report</Text>
                  )}
                </Pressable>
                <Pressable
                  onPress={close}
                  disabled={state === 'submitting'}
                  style={styles.secondaryButton}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: state === 'submitting' }}
                  accessibilityLabel="Cancel reporting this response"
                >
                  <Text style={styles.secondaryButtonText}>Cancel</Text>
                </Pressable>
              </ScrollView>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </AiOutputReportingContext.Provider>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(13, 9, 20, 0.62)',
    paddingHorizontal: SPACING.md,
    paddingBottom: SPACING.md,
  },
  sheet: {
    // Inert on phones (the sheet is already the full padded width); caps and centres
    // it on regular-width iPad windows so it never spans the whole 1024-1366pt window.
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    alignSelf: 'center',
    maxHeight: '88%',
    borderRadius: RADIUS.xl,
    backgroundColor: LUXURY.colors.pearl,
    borderWidth: 1,
    borderColor: LUXURY.colors.border,
    overflow: 'hidden',
    ...SHADOWS.editorialRaised,
  },
  formContent: {
    padding: SPACING.xl,
    paddingBottom: SPACING.xl,
  },
  resultContent: {
    padding: SPACING.xl,
    gap: SPACING.md,
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: RADIUS.pill,
    backgroundColor: LUXURY.colors.border,
    marginBottom: SPACING.lg,
  },
  eyebrow: {
    ...LUXURY.typography.sectionLabel,
    color: LUXURY.colors.plum,
    marginBottom: SPACING.xs,
  },
  title: {
    ...LUXURY.typography.displayTitle,
    color: LUXURY.colors.ink,
  },
  body: {
    ...LUXURY.typography.body,
    color: LUXURY.colors.graphite,
    marginTop: SPACING.sm,
  },
  reasonList: {
    gap: SPACING.sm,
    marginTop: SPACING.xl,
  },
  reasonOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    minHeight: 48,
    paddingHorizontal: SPACING.md,
    borderWidth: 1,
    borderColor: LUXURY.colors.hairline,
    borderRadius: RADIUS.md,
    backgroundColor: LUXURY.colors.cream,
  },
  reasonOptionSelected: {
    borderColor: LUXURY.colors.plum,
    backgroundColor: LUXURY.colors.pearl,
  },
  radio: {
    width: 20,
    height: 20,
    borderRadius: RADIUS.pill,
    borderWidth: 1.5,
    borderColor: LUXURY.colors.stone,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioSelected: {
    borderColor: LUXURY.colors.plum,
  },
  radioDot: {
    width: 10,
    height: 10,
    borderRadius: RADIUS.pill,
    backgroundColor: LUXURY.colors.plum,
  },
  reasonText: {
    ...LUXURY.typography.body,
    color: LUXURY.colors.ink,
    flexShrink: 1,
  },
  reasonTextSelected: {
    ...LUXURY.typography.bodyStrong,
    color: LUXURY.colors.plum,
  },
  notesInput: {
    ...LUXURY.typography.body,
    minHeight: 104,
    marginTop: SPACING.lg,
    padding: SPACING.md,
    borderWidth: 1,
    borderColor: LUXURY.colors.hairline,
    borderRadius: RADIUS.md,
    color: LUXURY.colors.ink,
    backgroundColor: LUXURY.colors.cream,
  },
  primaryButton: {
    minHeight: 52,
    marginTop: SPACING.lg,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: LUXURY.colors.plum,
  },
  primaryButtonDisabled: {
    opacity: 0.5,
  },
  primaryButtonText: {
    ...LUXURY.typography.cta,
    color: LUXURY.colors.inverse,
  },
  secondaryButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: SPACING.xs,
  },
  secondaryButtonText: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.plum,
  },
});
