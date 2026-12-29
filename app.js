import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Pressable,
  Image,
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  Modal,
  Alert,
  Linking,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { ScannerCameraLease } from './components/scan-room/ScannerCameraLease';
import { StatusBar } from 'expo-status-bar';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';

import { useScanAnimation } from './hooks/useScanAnimation';
import {
  appendVisualContextEntry,
  consumeVisualContextScanIntent,
  isVisualContextRevisionCurrent,
} from './services/style-chat/eliseVisualContextStore';
import { buildEliseVisualContext } from './services/style-chat/buildEliseVisualContext';
import { supabase } from './services/supabaseClient';
import { useKScan } from './hooks/useKScan';
import { fetchDeferredCommerce } from './services/commerceHydration';
import { hydrateSelectedBatchCommerce } from './services/batchCommerceSelection';
import {
  saveScan,
  selectPurchaseOptionsSnapshot,
  attachScanPurchaseOptions,
  purchaseOptionsFingerprint,
  saveMultiItemScan,
  attachScanMultiItemCommerce,
  multiItemCommerceFingerprint,
} from './services/library';
import { createActorRequest, isActorRequestCurrent } from './services/actorContext';
import { isScannerCameraRequired } from './services/scannerCameraRequirement';
import { readScannerMediaChoices } from './services/scannerMediaChoices';
import { resolveSavedScanDestination } from './services/savedScanDestination';
import { hasUsableAnalyzedItem } from './services/failedScanActions';
import { setStyleChatHandoffContext } from './services/style-chat/styleChatHandoffContext';
import { scanGarmentDetails, scanPatternDetail } from './services/style-chat/scanGarmentDetails';
import { AnalysisCard } from './components/AnalysisCard';
import { ScanResultV2 } from './components/scan-results/ScanResultV2';
import { AddScanToClosetButton } from './components/scan-results/AddScanToClosetButton';
import { ScanLanding } from './components/scan-room/ScanLanding';
import { LiveScanCamera } from './components/scan-room/LiveScanCamera';
import { CaptureReview } from './components/scan-room/CaptureReview';
import { AnalyzingScan } from './components/scan-room/AnalyzingScan';
import { AddScanToDressingRoomModal } from './components/AddScanToDressingRoomModal';
import { PerceptionLayer } from './components/PerceptionLayer';
import { ScanButton } from './components/ScanButton';
import { useFeatureFreeze } from './hooks/useFeatureFreeze';
import {
  APP_BUILD_LABEL,
  DEV_FALLBACK_STATUS,
  QA_TOOLS_ENABLED,
} from './constants/build';
import {
  CLOSET_SEPARATION_V1,
  TEXTSCAN_UI_ENABLED,
  MULTI_IMAGE_SCANNER_ENABLED,
  SCAN_RESULTS_V2_UI_ENABLED,
  SCAN_ROOM_V2_UI_ENABLED,
} from './constants/featureFlags';
import { QA_FIXTURES } from './constants/qaFixtures';
import {
  BUTTONS,
  COLORS,
  LAYOUT,
  LOADING,
  LUXURY,
  RADIUS,
  SHADOWS,
  SPACING,
  TOAST,
  TYPOGRAPHY,
  viewfinder,
} from './constants/theme';
import { MEDIA_MAX_WIDTH, MODAL_MAX_WIDTH } from './services/responsiveLayout';

const EMPTY_METADATA = {
  category: '',
  color: '',
  silhouette: '',
};

const VOICE_UI_ENABLED = false;

// P-COPY-1: the post-save button's label and its route come from one place, so
// the label always names the section the route opens.
const SAVED_SCAN_DESTINATION = resolveSavedScanDestination(CLOSET_SEPARATION_V1);

/**
 * TextScan entry point inside the Scan surface.
 *
 * - Rendered as a subtle pill above the capture button.
 * - Uses the existing dark Scan HUD styling (ivory text, champagne/gold border).
 * - Tapping pushes /text-scan and leaves the camera view completely.
 */
function TextScanEntryPoint({ enabled }) {
  const router = useRouter();

  if (!enabled) return null;

  return (
    <TouchableOpacity
      testID="textscan-entry-button"
      style={styles.textScanEntry}
      onPress={() => router.push('/text-scan')}
      activeOpacity={0.86}
      accessibilityRole="button"
      accessibilityLabel="Open TextScan"
      accessibilityHint="Describes a fashion item with text instead of the camera"
    >
      <Text style={styles.textScanEntryText}>✧ TextScan</Text>
    </TouchableOpacity>
  );
}

/**
 * FUTURE: Voice input entry point.
 * When microphone permission, privacy disclosures, and backend voice contract
 * are ready, mount a voice input affordance near the capture controls. Keep
 * disabled until approved.
 */
function VoiceInputPlaceholder() {
  if (!VOICE_UI_ENABLED) return null;
  return null;
}

function ErrorToast({ message, onDismiss }) {
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(opacity, {
      toValue: 1,
      duration: 250,
      useNativeDriver: true,
    }).start();

    const timer = setTimeout(() => {
      Animated.timing(opacity, {
        toValue: 0,
        duration: 250,
        useNativeDriver: true,
      }).start(() => {
        if (onDismiss) onDismiss();
      });
    }, 3000);

    return () => clearTimeout(timer);
  }, [onDismiss, opacity]);

  return (
    <Animated.View style={[styles.errorToast, { opacity }]}>
      <Text style={styles.errorToastText}>{message}</Text>
    </Animated.View>
  );
}

function SavedToast({ onDismiss }) {
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
    const timer = setTimeout(() => {
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => {
        if (onDismiss) onDismiss();
      });
    }, 1800);
    return () => clearTimeout(timer);
  }, [onDismiss, opacity]);

  // POLISH-009: a scan is saved to Recent Scans. With the Closet separated into
  // owned wardrobe (CLOSET_SEPARATION_V1), "Style Closet" named a place the
  // scan never appears. The toast is also announced once, on mount -- it was
  // sighted-only.
  const message = CLOSET_SEPARATION_V1 ? 'Saved to Recent Scans' : 'Saved to Style Closet';
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility?.(message);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Animated.View style={[styles.savedToast, { opacity }]} accessibilityLiveRegion="polite">
      <Text style={styles.savedToastText}>{message}</Text>
    </Animated.View>
  );
}

function ActionButton({ label, onPress, variant = 'primary', disabled = false }) {
  const isPrimary = variant === 'primary';
  const isSecondary = variant === 'secondary';
  const isTertiary = variant === 'tertiary';

  return (
    <TouchableOpacity
      style={[
        styles.actionButtonBase,
        isPrimary ? styles.primaryButton : null,
        isSecondary ? styles.secondaryButton : null,
        isTertiary ? styles.tertiaryButton : null,
        disabled ? styles.buttonDisabled : null,
      ]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.86}
      accessibilityLabel={label}
    >
      <Text
        style={[
          styles.actionButtonText,
          isPrimary ? styles.primaryButtonText : null,
          isSecondary ? styles.secondaryButtonText : null,
          isTertiary ? styles.tertiaryButtonText : null,
        ]}
        numberOfLines={2}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function ProcessingPanel() {
  const [showSpinner, setShowSpinner] = useState(false);
  const [showLongWait, setShowLongWait] = useState(false);

  useEffect(() => {
    const spinnerTimer = setTimeout(() => setShowSpinner(true), 200);
    const longWaitTimer = setTimeout(() => setShowLongWait(true), 10000);
    return () => {
      clearTimeout(spinnerTimer);
      clearTimeout(longWaitTimer);
    };
  }, []);

  return (
    <View style={styles.processingPanel}>
      <View style={styles.processingIndicatorSlot}>
        {showSpinner ? (
          <ActivityIndicator size={LOADING.indicatorSize} color={COLORS.activeVision} />
        ) : (
          <View style={styles.processingIndicatorHalo} />
        )}
      </View>
      <Text style={styles.processingText}>Analyzing your look…</Text>
      <Text style={styles.processingCaption}>
        {showLongWait
          ? 'Analysis is taking longer than expected. Please try again if it continues.'
          : 'This may take a moment'}
      </Text>
    </View>
  );
}

function QAPanel({ status, onSelectFixture }) {
  if (!QA_TOOLS_ENABLED) return null;

  return (
    <View style={styles.qaPanel} testID="qa-panel">
      <Text style={styles.qaTitle}>QA</Text>
      <Text style={styles.qaText}>Build: {APP_BUILD_LABEL}</Text>
      <Text style={styles.qaText}>DEV_FALLBACK: {DEV_FALLBACK_STATUS}</Text>
      <Text style={styles.qaText}>Static QA: enabled</Text>
      <Text style={styles.qaText}>State: {status}</Text>
      <View style={styles.qaFixtureGrid}>
        {QA_FIXTURES.map((fixture) => (
          <TouchableOpacity
            key={fixture.id}
            style={[
              styles.qaFixtureButton,
              status !== 'idle' ? styles.qaFixtureButtonDisabled : null,
            ]}
            onPress={() => onSelectFixture(fixture)}
            disabled={status !== 'idle'}
            activeOpacity={0.78}
          >
            <Text style={styles.qaFixtureText}>{fixture.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

export default function App() {
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const cameraRef = useRef(null);
  // Scanner-local opt-outs must settle BEFORE any CameraView or photo action is
  // exposed. Re-read on navigation focus so Privacy settings apply immediately.
  // Storage failure is fail-closed rather than silently overriding a saved OFF.
  const [scannerMediaChoices, setScannerMediaChoices] = useState(null);
  const [scannerMediaError, setScannerMediaError] = useState(false);

  useFocusEffect(useCallback(() => {
    let current = true;
    setScannerMediaChoices(null);
    setScannerMediaError(false);
    readScannerMediaChoices()
      .then((choices) => {
        if (current) setScannerMediaChoices(choices);
      })
      .catch(() => {
        if (current) setScannerMediaError(true);
      });
    return () => { current = false; };
  }, []));

  // Android does not relaunch the app after a user grants camera access in
  // Settings. Re-read the permission whenever the app returns to the foreground
  // so the scanner gate clears immediately instead of requiring a process restart.
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' || permission?.granted) return;
      getPermission().catch(() => {
        // Keep the existing denied gate if the OS permission read fails.
      });
    });

    return () => subscription.remove();
  }, [getPermission, permission?.granted]);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const { isFeatureEnabled, isLoading: featureFreezeLoading } = useFeatureFreeze();
  const dressingRoomsEnabled = !featureFreezeLoading && isFeatureEnabled('dressingRooms');
  const styleChatEnabled = !featureFreezeLoading && isFeatureEnabled('styleChat');
  const textScanEnabled =
    TEXTSCAN_UI_ENABLED && !featureFreezeLoading && isFeatureEnabled('textScan');

  const {
    status,
    photo,
    selectedImages,
    analysis,
    commerceStatus,
    retryCommerce,
    multiItemCommerce,
    multiItemCommerceStatus,
    retryMultiItemCommerce,
    error,
    nonFashionMessage,
    isAnalyzing,
    selectedCandidateId,
    capturePhoto,
    runAnalysis,
    retake,
    dismissResult,
    retry,
    selectConfirmationCandidate,
    analyzeSelectedCandidate,
    analyzeSelectedCandidates,
    selectStaticFixture,
    selectGalleryPhoto,
    addGalleryPhotos,
    removeSelectedImage,
  } = useKScan();

  // Every reachable Scanner camera/gallery action goes through the device-local
  // choice gate. ON is not an OS grant; CameraView is separately OS-gated.
  const showScannerChoiceBlocked = (kind) => {
    Alert.alert(
      `Scanner ${kind} is turned off`,
      'You can change this Scanner choice in Privacy settings. Android/iOS permissions are managed separately.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Privacy Settings', onPress: () => router.push('/privacy') },
      ],
    );
  };
  const capturePhotoIfEnabled = () => {
    if (scannerMediaChoices?.camera) return capturePhoto(cameraRef);
    showScannerChoiceBlocked('Camera');
  };
  const selectGalleryIfEnabled = () => {
    if (scannerMediaChoices?.photos) return selectGalleryPhoto();
    showScannerChoiceBlocked('Photos');
  };
  const addGalleryIfEnabled = () => {
    if (scannerMediaChoices?.photos) return addGalleryPhotos();
    showScannerChoiceBlocked('Photos');
  };

  // Restored multi-photo result orchestration lives at the screen layer so the
  // governed ten-slot useKScan hook contract remains unchanged.
  const [batchSelectedCandidateIds, setBatchSelectedCandidateIds] = useState([]);
  const [batchItems, setBatchItems] = useState([]);
  const [batchItemStates, setBatchItemStates] = useState({});
  const [batchQueueActive, setBatchQueueActive] = useState(false);
  const [batchQueueNotice, setBatchQueueNotice] = useState(null);
  const [batchRemainingCandidateIds, setBatchRemainingCandidateIds] = useState([]);
  const [batchSelectedItemId, setBatchSelectedItemId] = useState(null);
  const [savedBatchScanIds, setSavedBatchScanIds] = useState({});
  // Selected-item commerce belongs to the batch screen, never to the
  // unselected detection shelf or another garment's cached request.
  const [batchCommerceStatuses, setBatchCommerceStatuses] = useState({});
  const batchCommerceFlightsRef = useRef(new Map());
  const batchCommerceAttemptedRef = useRef(new Set());
  const attachedBatchPurchaseOptionsRef = useRef(new Set());
  const [addAllBatchToRoom, setAddAllBatchToRoom] = useState(false);
  const batchSessionKeyRef = useRef(null);
  const batchGroupIdRef = useRef(null);
  const batchGenerationRef = useRef(0);
  const batchSavingItemIdsRef = useRef(new Map());
  const batchActorRequestRef = useRef(null);
  const batchQueueLockRef = useRef(false);
  const batchSavedIdsRef = useRef({});

  const trueMultiPhotoSession =
    MULTI_IMAGE_SCANNER_ENABLED &&
    status === 'result' &&
    Array.isArray(analysis?.confirmationCandidates) &&
    analysis.confirmationCandidates.length > 0 &&
    (selectedImages.length > 1 || analysis.confirmationCandidates.length > 1);

  const batchSessionKey = trueMultiPhotoSession
    ? [
        ...selectedImages.map((image) => image.id),
        ...analysis.confirmationCandidates.map((candidate) => candidate.id),
      ].join('|')
    : null;

  const batchCandidateDescriptors = trueMultiPhotoSession
    ? analysis.confirmationCandidates.map((candidate) => {
        const identification = candidate.source?.identification ?? {};
        const attributes = candidate.source?.attributes ?? {};
        return {
          id: candidate.id,
          label: candidate.label || candidate.category || 'Fashion item',
          category: candidate.category || attributes.category || null,
          subtype: candidate.subtype || identification.subtype || null,
          primaryColor:
            identification.primary_color ||
            (Array.isArray(attributes.colorPalette) ? attributes.colorPalette[0] : null) ||
            null,
          sourceImageIndex: Number.isInteger(candidate.sourceImageIndex)
            ? candidate.sourceImageIndex
            : 0,
          sourceImageId: candidate.sourceImageId || 'primary',
        };
      })
    : [];

  const activeBatchItem =
    batchItems.find((item) => item.id === batchSelectedItemId) ?? batchItems[0] ?? null;
  const batchResultVisible = trueMultiPhotoSession && Boolean(activeBatchItem);

  const activeResultCandidate = Array.isArray(analysis?.confirmationCandidates)
    ? analysis.confirmationCandidates.find((candidate) => candidate.id === selectedCandidateId) ?? null
    : null;
  const displayAnalysis = batchResultVisible ? activeBatchItem.analysis : analysis;
  const activeResultImageUri = batchResultVisible
    ? activeBatchItem.sourceImageUri
    : activeResultCandidate?.sourceImageUri ?? photo?.uri ?? null;
  const activeResultSource = batchResultVisible
    ? activeBatchItem.source
    : activeResultCandidate?.sourceImageSource ?? photo?.source ?? 'scan';
  const activeBatchSavedId = activeBatchItem ? savedBatchScanIds[activeBatchItem.id] ?? null : null;
  const batchItemSummaries = batchSelectedCandidateIds.map((id) => {
    const item = batchItems.find((entry) => entry.id === id)
      ?? batchCandidateDescriptors.find((entry) => entry.id === id);
    return item ? {
      id: item.id,
      label: item.label,
      sourceImageIndex: item.sourceImageIndex,
      detailStatus: item.detailStatus ?? 'complete',
    } : null;
  }).filter(Boolean);
  const failedBatchCandidateIds = batchSelectedCandidateIds.filter((id) => batchItemStates[id] === 'failed');

  const router = useRouter();
  const params = useLocalSearchParams();
  const returnToSessionId = params?.returnToSessionId ? String(params.returnToSessionId) : null;
  const visualContextIntentId = params?.visualContextIntentId ? String(params.visualContextIntentId) : null;
  // A photo with several garments stays on the picker until one is chosen; only then
  // does the scan go back to the conversation that asked for it.
  const isReturningToElise = Boolean(returnToSessionId) &&
    !(analysis?.confirmationCandidates?.length > 1 && !analysis.selectedItemResult);
  const eligibleBatchSession = trueMultiPhotoSession && !returnToSessionId;

  // A source/candidate identity change is a genuinely new batch. Reset only on
  // that boundary (or when leaving the batch path), never because commerce or
  // other enrichment replaced the analysis object.
  useEffect(() => {
    if (!eligibleBatchSession || !batchSessionKey) {
      if (batchSessionKeyRef.current !== null) {
        batchGenerationRef.current += 1;
        batchSessionKeyRef.current = null;
        batchGroupIdRef.current = null;
        batchActorRequestRef.current = null;
        batchQueueLockRef.current = false;
        batchSavedIdsRef.current = {};
        batchSavingItemIdsRef.current.clear();
        setBatchSelectedCandidateIds([]);
        setBatchItems([]);
        setBatchItemStates({});
        setBatchQueueActive(false);
        setBatchQueueNotice(null);
        setBatchRemainingCandidateIds([]);
        setBatchSelectedItemId(null);
        setSavedBatchScanIds({});
        for (const controller of batchCommerceFlightsRef.current.values()) controller.abort();
        batchCommerceFlightsRef.current.clear();
        batchCommerceAttemptedRef.current.clear();
        attachedBatchPurchaseOptionsRef.current.clear();
        setBatchCommerceStatuses({});
        setAddAllBatchToRoom(false);
      }
      return;
    }
    if (batchSessionKeyRef.current === batchSessionKey) return;

    batchGenerationRef.current += 1;
    batchSessionKeyRef.current = batchSessionKey;
    batchActorRequestRef.current = createActorRequest();
    batchQueueLockRef.current = false;
    batchSavedIdsRef.current = {};
    batchGroupIdRef.current =
      `multi-${Date.now().toString(36)}-${batchGenerationRef.current}`;
    batchSavingItemIdsRef.current.clear();
    setBatchSelectedCandidateIds([]);
    setBatchItems([]);
    setBatchItemStates({});
    setBatchQueueActive(false);
    setBatchQueueNotice(null);
    setBatchRemainingCandidateIds([]);
    setBatchSelectedItemId(null);
    setSavedBatchScanIds({});
    for (const controller of batchCommerceFlightsRef.current.values()) controller.abort();
    batchCommerceFlightsRef.current.clear();
    batchCommerceAttemptedRef.current.clear();
    attachedBatchPurchaseOptionsRef.current.clear();
    setBatchCommerceStatuses({});
    setAddAllBatchToRoom(false);
  }, [eligibleBatchSession, batchSessionKey]);

  const [qaPanelVisible, setQaPanelVisible] = useState(false);
  const qaTapRef = useRef({ count: 0, lastTap: 0 });

  // Scan Room V2 state
  const [v2CameraVisible, setV2CameraVisible] = useState(false);
  const [v2AnalyzingMinComplete, setV2AnalyzingMinComplete] = useState(false);

  const handleHome = useCallback(() => {
    if (returnToSessionId) {
      if (visualContextIntentId) consumeVisualContextScanIntent(visualContextIntentId);
      router.replace(`/style-chat/${returnToSessionId}`);
      return;
    }
    router.replace('/');
  }, [router, returnToSessionId, visualContextIntentId]);

  useEffect(() => {
    if (!permission?.granted || isCameraReady) return undefined;
    const timer = setTimeout(() => {
      setIsCameraReady(true);
    }, 2500);
    return () => clearTimeout(timer);
  }, [permission?.granted, isCameraReady]);

  useEffect(() => {
    if (typeof __DEV__ === 'undefined' || !__DEV__) return;
    console.log(`[K-SCAN] Build: ${APP_BUILD_LABEL}`);
    console.log('[K-SCAN] __DEV__:', true);
    console.log(`[K-SCAN] DEV_FALLBACK: ${DEV_FALLBACK_STATUS}`);
    console.log(`[K-SCAN] Static QA path enabled: ${QA_TOOLS_ENABLED}`);
    if (QA_TOOLS_ENABLED) console.log('[K-SCAN] QA tools active');
  }, []);

  useEffect(() => {
    if (status === 'processing') {
      setV2AnalyzingMinComplete(false);
    }
  }, [status, isReturningToElise]);

  useEffect(() => {
    if (!v2CameraVisible) {
      setIsCameraReady(false);
    }
  }, [v2CameraVisible]);

  const handleBrandPress = useCallback(() => {
    if (!QA_TOOLS_ENABLED) return;

    const now = Date.now();
    const previous = qaTapRef.current;
    const count = now - previous.lastTap < 800 ? previous.count + 1 : 1;
    qaTapRef.current = { count, lastTap: now };

    if (count >= 3) {
      qaTapRef.current = { count: 0, lastTap: 0 };
      setQaPanelVisible((visible) => !visible);
    }
  }, []);

  const renderBrandTitle = () => (
    <TouchableOpacity
      onPress={handleBrandPress}
      activeOpacity={QA_TOOLS_ENABLED ? 0.82 : 1}
      accessibilityLabel="K-SCAN"
    >
      <Text style={styles.brandTitle}>K-SCAN</Text>
    </TouchableOpacity>
  );

  const handleSelectFixture = useCallback(
    (fixture) => {
      if (!QA_TOOLS_ENABLED) return;
      const resolved = Image.resolveAssetSource(fixture.source);
      selectStaticFixture(resolved?.uri, fixture.id);
      setQaPanelVisible(false);
    },
    [selectStaticFixture]
  );

  // hasSavedRef: prevents saving the same result twice if the effect re-fires.
  // Reset to false when a new analysis starts (status → processing).
  const hasSavedRef = useRef(false);
  // Build 32: separate save-once guard and saved-id for the multi-item path,
  // independent of hasSavedRef/savedScanId above (single-item scans never set
  // this; multi-item scans never set the other).
  const hasSavedMultiItemRef = useRef(false);
  const [savedMultiItemScanId, setSavedMultiItemScanId] = useState(null);
  const [savedToast, setSavedToast] = useState(false);
  const [savedScanId, setSavedScanId] = useState(null);
  // Persistence generation survives benign analysis-object replacements (for
  // example deferred commerce/sneaker enrichment) but changes for a genuinely
  // new scan or an unmount. Async saves may surface their id only while the
  // generation that started them is still current.
  const scanPersistenceGenerationRef = useRef(0);
  useEffect(() => () => {
    scanPersistenceGenerationRef.current += 1;
  }, []);
  const [scanRoomModalVisible, setScanRoomModalVisible] = useState(false);

  const toggleBatchCandidate = useCallback((candidateId) => {
    if (!eligibleBatchSession || batchQueueActive) return;
    if (!batchCandidateDescriptors.some((candidate) => candidate.id === candidateId)) return;
    if (batchItemStates[candidateId] === 'ready') return;
    setBatchSelectedCandidateIds((current) => (
      current.includes(candidateId)
        ? current.filter((id) => id !== candidateId)
        : [...current, candidateId]
    ));
  }, [
    eligibleBatchSession,
    batchQueueActive,
    batchCandidateDescriptors,
    batchItemStates,
  ]);

  const runBatchQueue = useCallback(async (candidateIdsOverride = null) => {
    if (!eligibleBatchSession || batchQueueLockRef.current ||
        !isActorRequestCurrent(batchActorRequestRef.current)) return;
    const sourceIds = Array.isArray(candidateIdsOverride) && candidateIdsOverride.length > 0
      ? candidateIdsOverride
      : batchSelectedCandidateIds;
    const ids = [];
    const seen = new Set();
    for (const candidateId of sourceIds) {
      if (
        typeof candidateId !== 'string' ||
        !candidateId ||
        seen.has(candidateId) ||
        (batchItemStates[candidateId] === 'ready' &&
          batchItems.find((item) => item.id === candidateId)?.detailStatus !== 'partial')
      ) continue;
      seen.add(candidateId);
      ids.push(candidateId);
    }
    if (ids.length === 0) return;

    const generation = batchGenerationRef.current;
    batchQueueLockRef.current = true;
    setBatchQueueActive(true);
    setBatchQueueNotice(null);
    setBatchRemainingCandidateIds([]);
    setBatchItemStates((current) => {
      const next = { ...current };
      for (const id of ids) {
        if (next[id] !== 'ready') next[id] = 'queued';
      }
      return next;
    });

    let outcome;
    try {
      outcome = await analyzeSelectedCandidates(ids, (event) => {
        if (generation !== batchGenerationRef.current) return;
        if (!event?.candidateId || !event.state) return;
        setBatchItemStates((current) => ({
          ...current,
          [event.candidateId]: event.state,
        }));
        if (event.state === 'ready' && event.item) {
          const item = { ...event.item, batchGeneration: generation };
          // An explicit selected-item retry supersedes the previous item's
          // commerce result even within the SAME batch generation. Abort the
          // old offer request and allow one fresh MODE B call for this version.
          const commerceFlightKey = `${generation}:${item.id}`;
          batchCommerceFlightsRef.current.get(commerceFlightKey)?.abort();
          batchCommerceFlightsRef.current.delete(commerceFlightKey);
          batchCommerceAttemptedRef.current.delete(commerceFlightKey);
          setBatchCommerceStatuses((current) => {
            const next = { ...current };
            delete next[item.id];
            return next;
          });
          setBatchItems((current) => (
            current.some((entry) => entry.id === item.id)
              ? current.map((entry) => entry.id === item.id ? item : entry)
              : [...current, item]
          ));
          setBatchSelectedItemId((current) => current || event.item.id);
        } else if (event.state === 'failed' && event.message) {
          setBatchQueueNotice(event.message);
        }
      });
    } catch {
      outcome = { halted: 'failed', message: 'The remaining items could not be analyzed. Please try again.' };
    }

    if (generation !== batchGenerationRef.current) return;
    batchQueueLockRef.current = false;
    setBatchQueueActive(false);

    if (outcome?.halted === 'quota') {
      setBatchQueueNotice(
        outcome.message || 'Daily scan limit reached. You can resume the remaining items later.',
      );
      setBatchRemainingCandidateIds(
        Array.isArray(outcome.remainingCandidateIds) ? outcome.remainingCandidateIds : [],
      );
      return;
    }

    if (outcome?.halted && outcome.halted !== 'superseded') {
      setBatchQueueNotice(outcome.message || 'The remaining items could not be analyzed.');
    }
    setBatchRemainingCandidateIds([]);
  }, [
    eligibleBatchSession,
    batchQueueActive,
    batchSelectedCandidateIds,
    batchItemStates,
    batchItems,
    analyzeSelectedCandidates,
  ]);

  const resumeBatchQueue = useCallback(() => {
    if (batchRemainingCandidateIds.length === 0 || batchQueueActive) return;
    void runBatchQueue(batchRemainingCandidateIds);
  }, [batchRemainingCandidateIds, batchQueueActive, runBatchQueue]);

  const persistBatchItem = useCallback(async (item) => {
    if (!item?.id || !item?.sourceImageUri || !item?.analysis) return null;
    if (item.batchGeneration !== batchGenerationRef.current) return null;
    const actorRequest = item.actorRequest;
    if (!isActorRequestCurrent(actorRequest)) return null;
    if (batchSavedIdsRef.current[item.id]) return batchSavedIdsRef.current[item.id];
    if (batchSavingItemIdsRef.current.has(item.id)) return batchSavingItemIdsRef.current.get(item.id);

    const generation = batchGenerationRef.current;
    const groupId = batchGroupIdRef.current
      ?? `multi-${Date.now().toString(36)}-${generation}`;
    batchGroupIdRef.current = groupId;
    const write = async () => {
      const saved = await saveScan({
        photoUri: item.sourceImageUri,
        analysis: {
          ...item.analysis,
          multiScan: {
            schemaVersion: 1,
            groupId,
            itemId: item.id,
            sourceImageId: item.sourceImageId,
            sourceImageIndex: item.sourceImageIndex,
            imageCount: Math.max(1, Math.min(selectedImages.length || 1, 5)),
            itemCount: Math.max(
              1,
              Math.min(batchSelectedCandidateIds.length || batchItems.length || 1, 5),
            ),
          },
        },
        source: item.source || 'scan',
        actorRequest,
      });

      if (
        saved &&
        generation === batchGenerationRef.current &&
        isActorRequestCurrent(actorRequest)
      ) {
        batchSavedIdsRef.current[item.id] = saved.id;
        setSavedBatchScanIds((current) => ({ ...current, [item.id]: saved.id }));
        setSavedToast(true);
        return saved.id;
      }
      if (generation === batchGenerationRef.current && isActorRequestCurrent(actorRequest)) {
        setBatchQueueNotice('This item could not be saved. Please try again.');
      }
      return null;
    };
    // Closet may join an automatic save. Both callers need the same saved ID.
    const pending = write().catch(() => {
      if (generation === batchGenerationRef.current && isActorRequestCurrent(actorRequest)) {
        setBatchQueueNotice('This item could not be saved. Please try again.');
      }
      return null;
    });
    batchSavingItemIdsRef.current.set(item.id, pending);
    try {
      return await pending;
    } finally {
      if (generation === batchGenerationRef.current) batchSavingItemIdsRef.current.delete(item.id);
    }
  }, [
    savedBatchScanIds,
    selectedImages.length,
    batchSelectedCandidateIds.length,
    batchItems.length,
  ]);

  // B35-SCAN-014: hydrate MODE B only after the customer selected and
  // identified THIS garment. Never block the selected-item detail queue on
  // retailer latency and never issue queries for unseen detection candidates.
  const hydrateBatchCommerceForItem = useCallback(async (item, { isRetry = false } = {}) => {
    if (!item?.id || !item.analysis?.commerceDeferred || !item.analysis?.commerceEvidence?.identification) return;
    const generation = item.batchGeneration;
    const actorRequest = item.actorRequest;
    const flightKey = `${generation}:${item.id}`;
    if (generation !== batchGenerationRef.current || !isActorRequestCurrent(actorRequest)) return;
    if (batchCommerceFlightsRef.current.has(flightKey)) return;
    if (!isRetry && batchCommerceAttemptedRef.current.has(flightKey)) return;
    batchCommerceAttemptedRef.current.add(flightKey);

    const controller = new AbortController();
    batchCommerceFlightsRef.current.set(flightKey, controller);
    setBatchCommerceStatuses((current) => ({ ...current, [item.id]: 'pending' }));
    const isCurrent = () =>
      generation === batchGenerationRef.current &&
      batchSessionKeyRef.current !== null &&
      isActorRequestCurrent(actorRequest);

    let outcome;
    try {
      outcome = await hydrateSelectedBatchCommerce(item, {
        fetchCommerce: fetchDeferredCommerce,
        isCurrent,
        signal: controller.signal,
      });
    } catch {
      outcome = { status: 'error', retryable: true };
    } finally {
      if (batchCommerceFlightsRef.current.get(flightKey) === controller) {
        batchCommerceFlightsRef.current.delete(flightKey);
      }
    }
    if (!isCurrent() || controller.signal.aborted) return;

    if ((outcome.status === 'success' || outcome.status === 'empty') && outcome.item) {
      // Only replace the exact item in this batch. Its source image and actor
      // binding are preserved by hydrateSelectedBatchCommerce.
      setBatchItems((current) => current.map((entry) =>
        // A late commerce answer must not overwrite a newer detail-analysis
        // object for the same garment after a partial-item retry.
        entry === item && entry.batchGeneration === generation ? outcome.item : entry,
      ));
      setBatchCommerceStatuses((current) => ({ ...current, [item.id]: outcome.status }));
    } else if (outcome.status === 'error') {
      setBatchCommerceStatuses((current) => ({
        ...current,
        [item.id]: outcome.retryable === false ? 'idle' : 'error',
      }));
    }
  }, []);

  useEffect(() => {
    if (!eligibleBatchSession) return;
    for (const item of batchItems) {
      if (item.analysis?.commerceDeferred && item.analysis?.commerceEvidence?.identification) {
        void hydrateBatchCommerceForItem(item);
      }
    }
  }, [eligibleBatchSession, batchItems, hydrateBatchCommerceForItem]);

  // A user can Save before the matching retailer response arrives. In that
  // case, patch the existing Recent Scan once commerce resolves, with the
  // actor captured from the original selected item. No duplicate saved rows.
  useEffect(() => {
    for (const item of batchItems) {
      const savedId = savedBatchScanIds[item.id];
      if (!savedId || !isActorRequestCurrent(item.actorRequest)) continue;
      const options = selectPurchaseOptionsSnapshot(item.analysis);
      if (!options.length) continue;
      const key = savedId + ':' + purchaseOptionsFingerprint(options);
      if (attachedBatchPurchaseOptionsRef.current.has(key)) continue;
      attachedBatchPurchaseOptionsRef.current.add(key);
      void attachScanPurchaseOptions(savedId, options, { actorRequest: item.actorRequest })
        .catch(() => attachedBatchPurchaseOptionsRef.current.delete(key));
    }
  }, [batchItems, savedBatchScanIds]);

  const saveAllBatchItems = useCallback(async () => {
    if (batchItems.length === 0) return;
    for (const item of batchItems) await persistBatchItem(item);
  }, [batchItems, persistBatchItem]);

  useEffect(() => () => {
    batchGenerationRef.current += 1;
    for (const controller of batchCommerceFlightsRef.current.values()) controller.abort();
    batchCommerceFlightsRef.current.clear();
    batchCommerceAttemptedRef.current.clear();
    attachedBatchPurchaseOptionsRef.current.clear();
  }, []);

  // Another garment from the same scan, after the first result. One tap identifies
  // that garment only; what is already identified is kept and never sent again.
  const exploreBatchCandidate = useCallback((candidateId) => {
    if (!eligibleBatchSession || batchQueueActive || batchQueueLockRef.current) return;
    if (batchSelectedCandidateIds.includes(candidateId)) return;
    if (!batchCandidateDescriptors.some((candidate) => candidate.id === candidateId)) return;
    setBatchSelectedCandidateIds((current) => [...current, candidateId]);
    void runBatchQueue([candidateId]);
  }, [
    eligibleBatchSession,
    batchQueueActive,
    batchSelectedCandidateIds,
    batchCandidateDescriptors,
    runBatchQueue,
  ]);

  // Preserve the established Scanner behavior for the one-selected-item case:
  // once that one item is completely analyzed, persist it automatically. A
  // PARTIAL item (detection only, the detail call failed) is not "completely
  // analyzed": saving it would pin a degraded record that a later successful
  // retry could never update. It waits for an explicit save or a retry.
  useEffect(() => {
    if (
      !eligibleBatchSession ||
      batchQueueActive ||
      batchSelectedCandidateIds.length !== 1 ||
      batchItems.length !== 1 ||
      batchItems[0].detailStatus === 'partial' ||
      savedBatchScanIds[batchItems[0].id]
    ) return;
    void persistBatchItem(batchItems[0]);
  }, [
    eligibleBatchSession,
    batchQueueActive,
    batchSelectedCandidateIds.length,
    batchItems,
    persistBatchItem,
    savedBatchScanIds,
  ]);

  // perceiving: true while the post-result PerceptionLayer (real metadata) is
  // running. The AnalysisCard is held back until perceiving becomes false.
  const [perceiving, setPerceiving] = useState(false);
  // procHudKey: bumped each time a new analysis starts so the processing
  // PerceptionLayer always mounts fresh even on retry.
  const [procHudKey, setProcHudKey] = useState(0);

  const prevStatus = useRef(status);
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = status;

    if (status === 'processing') {
      // A new analysis invalidates any save still resolving for the prior scan.
      // Enrichment while status=result does NOT change this generation.
      scanPersistenceGenerationRef.current += 1;
      // New analysis: reset post-result HUD and mount a fresh processing HUD
      setPerceiving(false);
      setProcHudKey(k => k + 1);
      setV2AnalyzingMinComplete(false);
      setSavedScanId(null);
      hasSavedRef.current = false; // arm save for the next result
      setSavedMultiItemScanId(null);
      hasSavedMultiItemRef.current = false;
      // The Add to Dressing Room sheet saves THIS scan's photo; a new analysis
      // replaces it, so an open (or latched) sheet must not carry over.
      setScanRoomModalVisible(false);
      return;
    }
    // When processing succeeds, briefly show the HUD with real metadata
    // before revealing the AnalysisCard (the cinematic reveal moment).
    // The post-result PerceptionLayer HUD only mounts when the legacy
    // (non-V2) scan room UI is active, so only gate on it there --
    // otherwise `perceiving` would stay true forever and the V2 result
    // Modal (ScanResultV2 / AnalysisCard) would never be allowed to render.
    if (prev === 'processing' && status === 'result') {
      setPerceiving(!SCAN_ROOM_V2_UI_ENABLED && !isReturningToElise);
      return;
    }
    // Clear on any reset path
    if (status === 'idle' || status === 'error' || status === 'non-fashion') {
      setPerceiving(false);
      // The photo the Add to Dressing Room sheet was saving is gone (dismissed,
      // retaken or failed). A flag left true would turn the next tap into a
      // no-op, because setting an already-true state re-presents nothing.
      setScanRoomModalVisible(false);
    }
  }, [status]);

  // Save each successful scan once to the local Style Library.
  // Fires when status becomes 'result' (photo and analysis are both populated).
  // hasSavedRef prevents duplicate saves if the effect re-runs before dismiss.
  useEffect(() => {
    if (
      status !== 'result' ||
      !photo?.uri ||
      !analysis ||
      // A selected garment keeps the detection's candidates for display only; it
      // is ONE item and this record holds its offers (attached below).
      (analysis.confirmationCandidates?.length && !analysis.selectedItemResult) ||
      hasSavedRef.current
    ) return;
    hasSavedRef.current = true;
    const saveGeneration = scanPersistenceGenerationRef.current;
    // Capture (actorId, actorEpoch, requestId) BEFORE the async save. The
    // persistence layer derives ownership from this and rejects the write if
    // the actor changed while the scan was being persisted.
    const actorRequest = createActorRequest();
    saveScan({ photoUri: photo.uri, analysis, source: photo.source || 'scan', actorRequest })
      .then(saved => {
        // Do not cancel merely because deferred enrichment replaced `analysis`.
        // Only a new scan/unmount generation or actor switch can make this save stale.
        if (
          saved &&
          saveGeneration === scanPersistenceGenerationRef.current &&
          isActorRequestCurrent(actorRequest)
        ) {
          setSavedScanId(saved.id);
          setSavedToast(true);
        }
      });
  }, [status, photo, analysis]);

  // v127: attach commerce that arrived after the scan row was already written.
  //
  // The save above captures purchase options at save time, which under v127 is
  // before providers have answered. This effect closes that window from the
  // other side: it fires whenever purchase options exist and the record id is
  // known, so it is correct whether commerce landed before or after the save
  // completed — the id simply appears later in the second case, and there is no
  // timer anywhere in this path.
  const attachedCommerceRef = useRef(null);
  useEffect(() => {
    if (status !== 'result' || !savedScanId) return;
    const options = selectPurchaseOptionsSnapshot(analysis);
    if (!options.length) return;
    // One attach per (record, shelf). Re-running for the same shelf would be
    // harmless — the write replaces rather than appends — but it would still be
    // a pointless write on every rerender. Keyed on shelf CONTENT, because
    // enrichment upgrades offers in place and so leaves the count unchanged.
    const key = savedScanId + ':' + purchaseOptionsFingerprint(options);
    if (attachedCommerceRef.current === key) return;
    attachedCommerceRef.current = key;
    const actorRequest = createActorRequest();
    attachScanPurchaseOptions(savedScanId, options, { actorRequest }).catch(() => null);
  }, [status, savedScanId, analysis]);

  // Build 32: save a multi-item detection result once.
  // Multi-photo batches fail closed until per-item source media is restored.
  useEffect(() => {
    if (
      status !== 'result' ||
      !photo?.uri ||
      !analysis?.confirmationCandidates?.length ||
      analysis.selectedItemResult || // saved as one item above, with its offers
      selectedImages.length > 1 ||
      hasSavedMultiItemRef.current
    ) return;
    hasSavedMultiItemRef.current = true;
    const saveGeneration = scanPersistenceGenerationRef.current;
    const actorRequest = createActorRequest();
    saveMultiItemScan({
      photoUri: photo.uri,
      analysis,
      candidates: analysis.confirmationCandidates,
      source: photo.source || 'scan',
      actorRequest,
    }).then(saved => {
      if (
        saved &&
        saveGeneration === scanPersistenceGenerationRef.current &&
        isActorRequestCurrent(actorRequest)
      ) {
        setSavedMultiItemScanId(saved.id);
      }
    });
  }, [status, photo, analysis, selectedImages.length]);

  // Build 32: attach multi-item commerce once hydration completes. Same
  // shape as the single-item attach effect above — correct whether commerce
  // lands before or after the record id is known, no timer.
  //
  // RP-111: keyed on shelf CONTENT, exactly as the single-item effect is. The
  // previous key was `count + shelfStatus`, which says nothing about what the
  // shelf contains: a refreshed shelf of three DIFFERENT products, or the same
  // products at a corrected price or in a corrected currency, has the same
  // count and the same status as the shelf it replaces, so the fresher result
  // was read as already-written and thrown away. Identical content still
  // fingerprints identically, so a rerender remains a no-op and this cannot
  // become a write storm.
  const attachedMultiItemCommerceRef = useRef(null);
  useEffect(() => {
    if (status !== 'result' || !savedMultiItemScanId) return;
    if (!Array.isArray(multiItemCommerce) || multiItemCommerce.length === 0) return;
    const key = savedMultiItemScanId + ':' + multiItemCommerceFingerprint(multiItemCommerce);
    if (attachedMultiItemCommerceRef.current === key) return;
    attachedMultiItemCommerceRef.current = key;
    const actorRequest = createActorRequest();
    attachScanMultiItemCommerce(savedMultiItemScanId, multiItemCommerce, { actorRequest }).catch(() => null);
  }, [status, savedMultiItemScanId, multiItemCommerce, multiItemCommerceStatus]);

  // When the scanner was opened from Elise, automatically return the structured
  // visual context to the originating session once analysis completes.
  const hasReturnedRef = useRef(false);
  useEffect(() => {
    if (status !== 'result' || !isReturningToElise || !returnToSessionId || !analysis || hasReturnedRef.current) return;
    hasReturnedRef.current = true;

    void (async () => {
      const intent = visualContextIntentId
        ? consumeVisualContextScanIntent(visualContextIntentId)
        : null;
      if (!intent || intent.sessionId !== returnToSessionId) {
        router.replace(`/style-chat/${returnToSessionId}`);
        return;
      }

      const { data } = await supabase.auth.getSession();
      const user = data.session?.user;
      if (!user) {
        router.replace(`/style-chat/${returnToSessionId}`);
        return;
      }
      const actorKey = `user:${user.id}`;
      if (
        intent.actorKey !== actorKey ||
        !isVisualContextRevisionCurrent(actorKey, returnToSessionId, intent.expectedRevision)
      ) {
        router.replace(`/style-chat/${returnToSessionId}`);
        return;
      }
      const meta = analysis?.metadata ?? {};
      const source = photo?.source === 'upload' ? 'upload' : 'scan';

      // Phase 2B.3: when Scanner produced a canonical V2 identity, hand THAT to
      // Elise rather than only the legacy display metadata. The identity is
      // reused verbatim — Elise never re-identifies a garment Scanner already
      // identified, so the handoff costs no second scan and the two surfaces
      // cannot disagree about what the item is.
      //
      // Absent when Scanner ran on the legacy contract, which leaves the
      // descriptive fields below as the only context exactly as today.
      const scannerIdentificationV2 =
        analysis?.identificationSnapshotV2?.identification ?? null;

      appendVisualContextEntry(actorKey, returnToSessionId, buildEliseVisualContext({
        actorKey,
        sessionId: returnToSessionId,
        source,
        status: 'ready',
        title: analysis.title || meta.displayCategory || meta.category || 'Fashion item',
        summary: analysis.result || null,
        category: meta.category || meta.displayCategory || null,
        colors: meta.color ? meta.color.split(', ').map((s) => s.trim()).filter(Boolean) : undefined,
        materials: meta.material || meta.materialEstimate ? [meta.material || meta.materialEstimate] : undefined,
        silhouette: meta.silhouette || null,
        styleAttributes: [
          ...scanPatternDetail(meta),
          ...(meta.styleTags || meta.styleDescriptors || []),
        ],
        brand: meta.brand || null,
        confidence: typeof meta.confidenceScore === 'number' ? meta.confidenceScore : undefined,
        ...(scannerIdentificationV2
          ? {
            identificationV2: scannerIdentificationV2,
            identificationState:
              scannerIdentificationV2.status === 'partial' ? 'partial' : 'ready',
          }
          : {}),
      }));

      router.replace(`/style-chat/${returnToSessionId}`);
    })();
  }, [status, analysis, isReturningToElise, returnToSessionId, visualContextIntentId, photo?.source, router]);

  // Android hardware back button — handle non-modal screens where React
  // Native's default behavior would exit the app instead of resetting state.
  // The result Modal already handles back via onRequestClose, so we only need
  // to intercept the states that render plain screens (no Modal).
  useEffect(() => {
    const onBack = () => {
      // When opened from Elise, back always returns to the originating session.
      if (returnToSessionId && status !== 'processing') {
        handleHome();
        return true;
      }
      // Block back during active analysis: aborting here would leave the
      // network request orphaned and the state machine in an undefined position.
      if (status === 'processing') return true;
      // Block back during the brief cinematic HUD reveal (< 1s window).
      if (status === 'result' && perceiving) return true;
      // result + !perceiving: AnalysisCard Modal handles back via onRequestClose.
      if (status === 'result') return false;
      // preview: discard the captured photo and return to camera.
      if (status === 'preview') { retake(); return true; }
      // non-fashion: return to camera without treating it as an error.
      if (status === 'non-fashion') { dismissResult(); return true; }
      // error: return to camera (retake clears state; dismissResult if no photo).
      if (status === 'error') {
        if (photo) { retake(); } else { dismissResult(); }
        return true;
      }
      // idle / capturing: allow default (exit app or navigate back).
      return false;
    };
    const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
    return () => sub.remove();
  }, [status, perceiving, photo, retake, dismissResult, returnToSessionId, handleHome]);

  const scanAnim = useScanAnimation(status === 'processing');

  // Camera access gates only the views that show the live camera. The Scan
  // landing (Upload Image, Describe an Item), photo review, analysis and result
  // views do not need it, so a user who declined the camera keeps the upload path.
  const cameraRequired = isScannerCameraRequired({
    roomV2Ui: SCAN_ROOM_V2_UI_ENABLED,
    status,
    v2CameraVisible,
    hasPhoto: Boolean(photo?.uri),
  });

  // Fail closed until the choices are read, except for a result already on screen:
  // it shows no camera and offers no photo picker, and replacing it with a loading
  // view would throw away the result the customer has just come back to.
  if (!scannerMediaChoices && (cameraRequired || status !== 'result')) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.centerContent}>
          {renderBrandTitle()}
          <Text style={styles.infoText}>
            {scannerMediaError
              ? 'We could not read your Scanner camera and photo choices. Review them in Privacy settings.'
              : 'Loading your Scanner media choices…'}
          </Text>
          {scannerMediaError ? (
            <ActionButton label="Privacy Settings" onPress={() => router.push('/privacy')} />
          ) : <ActivityIndicator color={COLORS.scanCyan} />}
          <ActionButton label="Back to Home" onPress={handleHome} variant="tertiary" />
        </View>
      </SafeAreaView>
    );
  }

  if (cameraRequired && !scannerMediaChoices.camera) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.centerContent}>
          {renderBrandTitle()}
          <Text style={styles.infoText}>
            Scanner Camera is OFF in your K Scan AI choices. Turn it ON in Privacy settings
            before opening the camera. This does not change device permission.
          </Text>
          <ActionButton label="Scanner Settings" onPress={() => router.push('/privacy')} />
          {SCAN_ROOM_V2_UI_ENABLED ? (
            <ActionButton label="Back" onPress={() => setV2CameraVisible(false)} variant="tertiary" />
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  if (cameraRequired && !permission) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.centerContent}>
          {renderBrandTitle()}
          <Text style={styles.infoText}>
            We need access to your camera to capture your look.
          </Text>
          <ActionButton label="Allow Camera" onPress={requestPermission} />
          {SCAN_ROOM_V2_UI_ENABLED ? (
            <ActionButton label="Back" onPress={() => setV2CameraVisible(false)} variant="tertiary" />
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  if (cameraRequired && !permission.granted) {
    // Once canAskAgain is false (iOS after any denial, Android after "Don't ask
    // again") the camera prompt is never shown again, so requestPermission()
    // resolves without any UI and the button did nothing. There it opens
    // Settings instead, which is what the copy asks for.
    const openSettingsInstead =
      (Platform.OS === 'ios' || Platform.OS === 'android') && permission.canAskAgain === false;
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <View style={styles.centerContent}>
          {renderBrandTitle()}
          <Text style={styles.infoText}>
            Camera access is currently disabled. Enable it in settings to continue.
          </Text>
          <ActionButton
            label={openSettingsInstead ? 'Open Settings' : 'Grant Access'}
            onPress={openSettingsInstead ? () => Linking.openSettings() : requestPermission}
          />
          {SCAN_ROOM_V2_UI_ENABLED ? (
            <ActionButton label="Back" onPress={() => setV2CameraVisible(false)} variant="tertiary" />
          ) : null}
        </View>
      </SafeAreaView>
    );
  }

  const renderViewfinder = (isProcessing = false) => (
    <View style={[styles.viewfinderOverlay, { pointerEvents: 'none' }]}>
      <View style={styles.viewfinderFrame}>
        <View style={[styles.corner, styles.topLeft]} />
        <View style={[styles.corner, styles.topRight]} />
        <View style={[styles.corner, styles.bottomLeft]} />
        <View style={[styles.corner, styles.bottomRight]} />
        {isProcessing && (
          <Animated.View
            style={[
              styles.scanningLine,
              {
                transform: [
                  {
                    translateY: scanAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [
                        -viewfinder.scanningLineOffset,
                        viewfinder.scanningLineOffset,
                      ],
                    }),
                  },
                ],
              },
            ]}
          />
        )}
      </View>
    </View>
  );

  const renderCameraScreen = () => (
    <View style={styles.cameraScreen}>
      <View style={styles.cameraStage}>
        <ScannerCameraLease />
        <CameraView
          style={styles.camera}
          ref={cameraRef}
          facing="back"
          onCameraReady={() => setIsCameraReady(true)}
        />

        <View style={[styles.cameraOverlay, { pointerEvents: 'box-none' }]}>
          <SafeAreaView style={styles.topBar}>
            {renderBrandTitle()}
            <Text style={styles.caption}>Capture your silhouette</Text>
            <Text style={styles.scanSafetyText}>
              Clothing-focused images only. Avoid faces, bystanders, or sensitive info.
            </Text>
            <View testID="scan-home-signal" style={styles.scanSignalBadge}>
              <Text style={styles.scanSignalText}>Scan Ready</Text>
            </View>
          </SafeAreaView>

          <Pressable
            onPress={handleHome}
            style={styles.homeButtonV1}
            accessibilityRole="button"
            accessibilityLabel="Go Home"
            accessibilityHint="Returns to the K Scan AI home screen"
          >
            <Text style={styles.homeButtonV1Text}>Home</Text>
          </Pressable>

          {status === 'idle' && (
            <TouchableOpacity
              testID="library-button"
              style={styles.libraryButton}
              onPress={() => router.push({ pathname: '/library', params: { section: 'closet' } })}
              disabled={isAnalyzing}
              activeOpacity={isAnalyzing ? 1 : 0.8}
            >
              <Text style={styles.libraryButtonText}>CLOSET</Text>
            </TouchableOpacity>
          )}

          {status === 'idle' && dressingRoomsEnabled && (
            <TouchableOpacity
              testID="dressing-rooms-camera-button"
              style={styles.roomsButton}
              onPress={() => router.push('/dressing-rooms')}
              disabled={isAnalyzing}
              activeOpacity={isAnalyzing ? 1 : 0.8}
            >
              <Text style={styles.libraryButtonText}>ROOMS</Text>
            </TouchableOpacity>
          )}

          {QA_TOOLS_ENABLED && status === 'idle' && (
            <TouchableOpacity
              testID="qa-toggle-button"
              style={styles.qaToggleButton}
              onPress={() => setQaPanelVisible((visible) => !visible)}
              activeOpacity={0.8}
            >
              <Text style={styles.qaToggleButtonText}>QA</Text>
            </TouchableOpacity>
          )}

          {renderViewfinder(false)}

          <View style={styles.bottomBar}>
            {/* Future TextScan / voice affordances — invisible while gated. */}
            <TextScanEntryPoint enabled={textScanEnabled} />
            <VoiceInputPlaceholder />
            {status === 'capturing' ? (
              <ActivityIndicator
                testID="capturing-indicator"
                size="small"
                color={COLORS.scanCyan}
              />
            ) : (
              <ScanButton
                testID="scan-button"
                onPress={capturePhotoIfEnabled}
                disabled={status !== 'idle' || !isCameraReady || isAnalyzing}
                pulse={status === 'idle'}
              />
            )}
          </View>

          {status === 'idle' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Privacy and data choices"
              onPress={() => router.push('/privacy')}
              style={styles.privacyFooter}
              hitSlop={12}
            >
              <Text style={styles.privacyFooterText}>Privacy & Data</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {status === 'error' && error && !photo && (
        <ErrorToast message={error} onDismiss={dismissResult} />
      )}
    </View>
  );

  const renderPreviewImage = () => {
    if (photo?.uri) {
      return <Image source={{ uri: photo.uri }} style={styles.preview} />;
    }

    return (
      <View style={styles.previewFallback}>
        {__DEV__ && (
          <Text style={styles.devWarning}>
            DEV: preview rendered without photo - check useKScan transitions
          </Text>
        )}
        <Text style={styles.infoText}>No captured image available.</Text>
      </View>
    );
  };

  const renderActionArea = () => {
    if (status === 'preview') {
      return (
        <View style={styles.actionsContainer}>
          {photo?.uri && dressingRoomsEnabled ? (
            <ActionButton
              label="Add Scan to Dressing Room"
              onPress={() => setScanRoomModalVisible(true)}
              variant="secondary"
            />
          ) : null}
          <ActionButton label="Analyze Style" onPress={runAnalysis} disabled={isAnalyzing} />
          <ActionButton label="Retake" onPress={retake} variant="secondary" disabled={isAnalyzing} />
        </View>
      );
    }

    if (status === 'processing') {
      return (
        <View style={styles.actionsContainer}>
          <ProcessingPanel />
        </View>
      );
    }

    if (status === 'non-fashion') {
      return (
        <View style={styles.actionsContainer}>
          <View style={styles.nonFashionPanel}>
            <Text style={styles.nonFashionTitle}>NO FASHION SIGNAL DETECTED</Text>
            <Text style={styles.nonFashionBody}>
              {nonFashionMessage ||
                "Point K-SCAN at apparel, footwear, or accessories and scan again."}
            </Text>
          </View>
          {photo?.uri && dressingRoomsEnabled ? (
            <ActionButton
              label="Add Scan to Dressing Room"
              onPress={() => setScanRoomModalVisible(true)}
              variant="secondary"
            />
          ) : null}
          <ActionButton label="Scan Again" onPress={dismissResult} disabled={isAnalyzing} />
        </View>
      );
    }

    if (status === 'error') {
      // A failed scan has no usable analysis to save, so we never offer to save
      // a scan the app just told the user failed. A failed selected-garment
      // analysis leaves the DETECTION result in `analysis` (Try Again resumes
      // from it); that is a list of garments, not an analyzed item (P-ERR-1).
      const hasUsableAnalysis = hasUsableAnalyzedItem(analysis);
      return (
        <View style={styles.actionsContainer}>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          {photo?.uri && dressingRoomsEnabled && hasUsableAnalysis ? (
            <ActionButton
              label="Add Scan to Dressing Room"
              onPress={() => setScanRoomModalVisible(true)}
              variant="secondary"
            />
          ) : null}
          <ActionButton label="Try Again" onPress={retry} variant="secondary" disabled={isAnalyzing} />
          <ActionButton label="Retake Photo" onPress={retake} variant="tertiary" disabled={isAnalyzing} />
        </View>
      );
    }

    return <View style={styles.actionsContainer} />;
  };

  const renderPreviewScreen = () => (
    <SafeAreaView style={styles.previewScreen}>
      <View style={styles.previewHeader}>
        <View style={styles.previewHeaderRow}>
          <View style={styles.previewHeaderLeft}>
            {renderBrandTitle()}
          </View>
          <Pressable
            onPress={handleHome}
            style={styles.homeButton}
            accessibilityRole="button"
            accessibilityLabel="Go Home"
            accessibilityHint="Returns to the K Scan AI home screen"
          >
            <Text style={styles.homeButtonText}>Home</Text>
          </Pressable>
        </View>
        <Text style={styles.subtitle}>Look Analyzer</Text>
      </View>

      <View style={styles.previewContainer}>
        {renderPreviewImage()}
        {status === 'processing' ? renderViewfinder(true) : null}
      </View>

      {renderActionArea()}
    </SafeAreaView>
  );

  const renderContent = () => {
    if (SCAN_ROOM_V2_UI_ENABLED) {
      switch (status) {
        case 'idle':
          if (!v2CameraVisible) {
            return (
              <ScanLanding
                onOpenCamera={() => setV2CameraVisible(true)}
                onUploadImage={selectGalleryIfEnabled}
                onTextScan={() => router.push('/text-scan')}
                onHome={handleHome}
                disabled={isAnalyzing}
                textScanEnabled={textScanEnabled}
              />
            );
          }
          return (
            <LiveScanCamera
              cameraRef={cameraRef}
              isCameraReady={isCameraReady}
              onCapture={capturePhotoIfEnabled}
              onCameraReady={() => setIsCameraReady(true)}
              onUpload={selectGalleryIfEnabled}
              onTextScan={() => router.push('/text-scan')}
              onBack={() => setV2CameraVisible(false)}
              onHome={handleHome}
              isAnalyzing={isAnalyzing}
              textScanEnabled={textScanEnabled}
            />
          );

        case 'capturing':
          return (
            <LiveScanCamera
              cameraRef={cameraRef}
              isCameraReady={isCameraReady}
              isCapturing
              onCapture={capturePhotoIfEnabled}
              onCameraReady={() => setIsCameraReady(true)}
              onUpload={selectGalleryIfEnabled}
              onTextScan={() => router.push('/text-scan')}
              onBack={() => setV2CameraVisible(false)}
              onHome={handleHome}
              isAnalyzing={isAnalyzing}
              textScanEnabled={textScanEnabled}
            />
          );

        case 'preview':
          if (!photo?.uri) {
            // Stay inside V2 UI if preview state exists without a valid image URI.
            return v2CameraVisible ? (
              <LiveScanCamera
                cameraRef={cameraRef}
                isCameraReady={isCameraReady}
                onCapture={capturePhotoIfEnabled}
                onCameraReady={() => setIsCameraReady(true)}
                onUpload={selectGalleryIfEnabled}
                onTextScan={() => router.push('/text-scan')}
                onBack={() => setV2CameraVisible(false)}
                onHome={handleHome}
                isAnalyzing={isAnalyzing}
                textScanEnabled={textScanEnabled}
              />
            ) : (
              <ScanLanding
                onOpenCamera={() => setV2CameraVisible(true)}
                onUploadImage={selectGalleryIfEnabled}
                onTextScan={() => router.push('/text-scan')}
                onHome={handleHome}
                disabled={isAnalyzing}
                textScanEnabled={textScanEnabled}
              />
            );
          }
          return (
            <CaptureReview
              imageUri={photo.uri}
              images={selectedImages}
              source={photo.source || 'camera'}
              onRetake={photo.source === 'upload' ? selectGalleryIfEnabled : retake}
              onAddImage={MULTI_IMAGE_SCANNER_ENABLED ? addGalleryIfEnabled : undefined}
              onRemoveImage={MULTI_IMAGE_SCANNER_ENABLED ? removeSelectedImage : undefined}
              onAnalyze={runAnalysis}
              onHome={handleHome}
              isAnalyzing={isAnalyzing}
            />
          );

        case 'processing':
          return (
            <AnalyzingScan
              imageUri={photo?.uri}
              isComplete={false}
              hasError={false}
              onMinimumDisplayComplete={() => setV2AnalyzingMinComplete(true)}
              onHome={handleHome}
            />
          );

        case 'result':
          // Hold the analyzing screen until the minimum display time has elapsed,
          // then reveal the result via the existing preview/result surface.
          if (!v2AnalyzingMinComplete) {
            return (
              <AnalyzingScan
                imageUri={photo?.uri}
                isComplete={true}
                hasError={false}
                onMinimumDisplayComplete={() => setV2AnalyzingMinComplete(true)}
                onHome={handleHome}
              />
            );
          }
          return renderPreviewScreen();

        case 'non-fashion':
        case 'error':
          if (!photo?.uri) {
            return v2CameraVisible ? (
              <LiveScanCamera
                cameraRef={cameraRef}
                isCameraReady={isCameraReady}
                onCapture={capturePhotoIfEnabled}
                onCameraReady={() => setIsCameraReady(true)}
                onUpload={selectGalleryIfEnabled}
                onTextScan={() => router.push('/text-scan')}
                onBack={() => setV2CameraVisible(false)}
                onHome={handleHome}
                isAnalyzing={isAnalyzing}
                textScanEnabled={textScanEnabled}
              />
            ) : (
              <ScanLanding
                onOpenCamera={() => setV2CameraVisible(true)}
                onUploadImage={selectGalleryIfEnabled}
                onTextScan={() => router.push('/text-scan')}
                onHome={handleHome}
                disabled={isAnalyzing}
                textScanEnabled={textScanEnabled}
              />
            );
          }
          return renderPreviewScreen();

        default:
          return renderCameraScreen();
      }
    }

    // Existing flow (flag disabled)
    switch (status) {
      case 'idle':
      case 'capturing':
        return renderCameraScreen();

      case 'preview':
      case 'processing':
      case 'result':
      case 'non-fashion':
        return renderPreviewScreen();

      case 'error':
        return photo ? renderPreviewScreen() : renderCameraScreen();

      default:
        return renderCameraScreen();
    }
  };

  // The result surface (ScanResultV2 / AnalysisCard) is a native <Modal>. On iOS
  // a sheet that must appear ABOVE it has to be mounted INSIDE that Modal, through
  // the surface's `overlay` prop: a sibling Modal shares the view controller that
  // is already presenting the result and is refused, which is why "Add to Dressing
  // Room" did nothing from a scan result. Where no result Modal is up (the preview,
  // non-fashion and error buttons) the same sheet mounts at the top level below.
  // Exactly one instance exists at any time.
  const resultSurfaceVisible = status === 'result' && !perceiving && !isReturningToElise;
  const addScanToRoomModal = dressingRoomsEnabled ? (
    <AddScanToDressingRoomModal
      visible={scanRoomModalVisible}
      localImageUri={activeResultImageUri}
      scan={{
        sourceType: activeResultSource === 'upload' ? 'upload_inspiration' : 'live_scan',
        sourceId: batchResultVisible ? activeBatchItem.id : photo?.qaFixtureName ?? null,
        result: displayAnalysis?.result ?? null,
        metadata: displayAnalysis?.metadata ?? null,
      }}
      additionalScans={addAllBatchToRoom && batchResultVisible ? batchItems
        .filter((item) => item.id !== activeBatchItem.id)
        .map((item) => ({
          localImageUri: item.sourceImageUri,
          scan: {
            sourceType: item.source === 'upload' ? 'upload_inspiration' : 'live_scan',
            sourceId: item.id,
            result: item.analysis?.result ?? null,
            metadata: item.analysis?.metadata ?? null,
          },
        })) : []}
      onClose={() => {
        setScanRoomModalVisible(false);
        setAddAllBatchToRoom(false);
      }}
    />
  ) : null;

  return (
    <View style={styles.container}>
      <StatusBar style={SCAN_ROOM_V2_UI_ENABLED && status !== 'result' && status !== 'error' ? 'dark' : 'light'} />
      {renderContent()}

      {QA_TOOLS_ENABLED && (
        <Modal
          visible={qaPanelVisible}
          animationType="fade"
          transparent
          onRequestClose={() => setQaPanelVisible(false)}
        >
          <QAPanel status={status} onSelectFixture={handleSelectFixture} />
        </Modal>
      )}

      {/* Processing HUD — only show old HUD when V2 is disabled */}
      {status === 'processing' && !SCAN_ROOM_V2_UI_ENABLED && (
        <PerceptionLayer
          key={procHudKey}
          metadata={null}
          onComplete={() => {}}
        />
      )}

      {savedToast && <SavedToast onDismiss={() => setSavedToast(false)} />}

      {SCAN_ROOM_V2_UI_ENABLED && status === 'error' && error && !photo?.uri && (
        <ErrorToast message={error} onDismiss={dismissResult} />
      )}

      {/* Post-result HUD: briefly shows real metadata before AnalysisCard slides up */}
      {status === 'result' && perceiving && !SCAN_ROOM_V2_UI_ENABLED && (
        <PerceptionLayer
          metadata={analysis?.metadata ?? EMPTY_METADATA}
          onComplete={() => setPerceiving(false)}
        />
      )}

      {resultSurfaceVisible && (
        (SCAN_RESULTS_V2_UI_ENABLED || eligibleBatchSession) ? (
          <ScanResultV2
            analysis={displayAnalysis}
            scanImageUri={activeResultImageUri}
            // The report target for this scan's AI prose: its persisted Recent
            // Scan id (saveScan resolves it a moment after the result appears),
            // else the persisted multi-item scan id (the confirmation step skips
            // the single-item save), else the QA fixture name. Null until one
            // exists, which hides the Report control instead of filing a report
            // the server cannot resolve.
            scanSourceId={batchResultVisible ? activeBatchSavedId : savedScanId ?? savedMultiItemScanId ?? photo?.qaFixtureName ?? null}
            // v127 (P1-B): only meaningful on this live-scan surface — a
            // reopened Recent Scan (app/library.tsx) renders AnalysisCard
            // without this prop, so it stays 'idle' there and the section
            // keeps its pre-existing hidden-when-empty behavior.
            commerceStatus={batchResultVisible
              ? (activeBatchItem?.analysis?.commerceDeferred
                ? (batchCommerceStatuses[activeBatchItem.id] ?? 'pending') : 'idle')
              : (analysis?.commerceDeferred ? commerceStatus : 'idle')}
            onRetryCommerce={batchResultVisible
              ? (activeBatchItem?.analysis?.commerceDeferred
                ? () => { void hydrateBatchCommerceForItem(activeBatchItem, { isRetry: true }); }
                : undefined)
              : retryCommerce}
            // Build 32: only meaningful on this live-scan surface, same reason
            // as commerceStatus above — a reopened Recent Scan renders from
            // its own persisted snapshot instead (see app/library.tsx).
            multiItemCommerce={batchResultVisible ? [] : multiItemCommerce}
            multiItemCommerceStatus={batchResultVisible ? 'idle' : multiItemCommerceStatus}
            onRetryMultiItemCommerce={batchResultVisible ? undefined : retryMultiItemCommerce}
            onDismiss={dismissResult}
            onSaveToLibrary={batchResultVisible
              ? activeBatchSavedId ? () => router.push(SAVED_SCAN_DESTINATION.route) : () => { void persistBatchItem(activeBatchItem); }
              : savedScanId ? () => router.push(SAVED_SCAN_DESTINATION.route) : undefined}
            saveActionLabel={batchResultVisible ? activeBatchSavedId ? SAVED_SCAN_DESTINATION.label : 'Save Item' : savedScanId ? SAVED_SCAN_DESTINATION.label : undefined}
            saveOpensScreen={Boolean(batchResultVisible ? activeBatchSavedId : savedScanId)}
            onAddToDressingRoom={dressingRoomsEnabled ? () => {
              if (batchResultVisible && !isActorRequestCurrent(batchActorRequestRef.current)) return;
              setAddAllBatchToRoom(false);
              setScanRoomModalVisible(true);
            } : undefined}
            closetAction={CLOSET_SEPARATION_V1 && (batchResultVisible || savedScanId) ? (
              <AddScanToClosetButton
                key={batchResultVisible ? activeBatchItem.id : savedScanId}
                scanId={batchResultVisible ? activeBatchSavedId : savedScanId}
                saveScanFirst={batchResultVisible ? () => persistBatchItem(activeBatchItem) : undefined}
              />
            ) : null}
            overlay={addScanToRoomModal}
            selectedCandidateId={selectedCandidateId}
            onSelectCandidate={selectConfirmationCandidate}
            onAnalyzeSelectedCandidate={analyzeSelectedCandidate}
            candidateReview={eligibleBatchSession && !batchResultVisible ? {
              stage: batchQueueActive ? 'processing' : 'review',
              imageCount: selectedImages.length,
              candidates: batchCandidateDescriptors,
              selectedCandidateIds: batchSelectedCandidateIds,
              itemStates: batchItemStates,
              onToggleCandidate: toggleBatchCandidate,
              onConfirmSelection: () => { void runBatchQueue(batchRemainingCandidateIds.length ? batchRemainingCandidateIds : null); },
              detectionNotice: analysis?.detectionNotice ?? null,
              queueNotice: batchQueueNotice,
            } : undefined}
            multiItem={batchResultVisible ? {
              imageCount: selectedImages.length,
              items: batchItemSummaries,
              selectedItemId: activeBatchItem.id,
              savedItemIds: new Set(Object.keys(savedBatchScanIds)),
              onSelectItem: setBatchSelectedItemId,
              otherCandidates: batchCandidateDescriptors.filter((candidate) => !batchSelectedCandidateIds.includes(candidate.id)),
              onExploreCandidate: batchQueueActive || batchRemainingCandidateIds.length ? undefined : exploreBatchCandidate,
              itemStates: batchItemStates,
              queueNotice: batchQueueNotice,
              onSaveAll: batchSelectedCandidateIds.length > 1 ? () => { void saveAllBatchItems(); } : undefined,
              saveAllDisabled: batchItems.length === 0,
              onAddAllToDressingRoom: dressingRoomsEnabled && batchItems.length > 1 ? () => {
                if (!isActorRequestCurrent(batchActorRequestRef.current)) return;
                setAddAllBatchToRoom(true);
                setScanRoomModalVisible(true);
              } : undefined,
              onResumeQueue: !batchQueueActive && batchRemainingCandidateIds.length ? resumeBatchQueue : undefined,
              resumeCount: batchRemainingCandidateIds.length,
              onRetryPartialItem: !batchQueueActive && activeBatchItem.detailStatus === 'partial'
                ? () => { void runBatchQueue([activeBatchItem.id]); }
                : undefined,
              onRetryFailedItems: !batchQueueActive && failedBatchCandidateIds.length
                ? () => { void runBatchQueue(failedBatchCandidateIds); }
                : undefined,
              failedCount: failedBatchCandidateIds.length,
            } : undefined}
            onAskStyleChat={styleChatEnabled ? () => {
              if (batchResultVisible && !isActorRequestCurrent(batchActorRequestRef.current)) return;
              const source = activeResultSource === 'upload' ? 'upload' : 'camera';
              const meta = displayAnalysis?.metadata ?? {};
              setStyleChatHandoffContext({
                source,
                imageUri: activeResultImageUri,
                // The garment itself ("denim skirt"), not only its broad group ("dress"):
                // this is all Elise knows about the piece on her first reply.
                category: meta.itemType || meta.category || null,
                color: meta.color || null,
                silhouette: meta.silhouette || null,
                material: meta.material || null,
                descriptors: [
                  ...scanGarmentDetails(meta),
                  ...(Array.isArray(meta.styleTags) ? meta.styleTags : []),
                ],
                analysisText: displayAnalysis?.result || null,
                createdAt: new Date().toISOString(),
              });
              router.push('/style-chat');
            } : undefined}
          />
        ) : (
          <AnalysisCard
            result={analysis?.result ?? ''}
            metadata={analysis?.metadata ?? EMPTY_METADATA}
            products={analysis?.products ?? []}
            // Same snapshot shape that saveScan persists, so the live result and
            // the reopened Recent Scan render the identical purchase cards.
            purchaseOptions={selectPurchaseOptionsSnapshot(analysis)}
            // v127 (P1-B): only meaningful on this live-scan surface — a
            // reopened Recent Scan (app/library.tsx) renders AnalysisCard
            // without this prop, so it stays 'idle' there and the section
            // keeps its pre-existing hidden-when-empty behavior.
            commerceStatus={analysis?.commerceDeferred ? commerceStatus : 'idle'}
            onRetryCommerce={retryCommerce}
            confirmationCandidates={analysis?.confirmationCandidates ?? []}
            selectedCandidateId={selectedCandidateId}
            onSelectCandidate={selectConfirmationCandidate}
            onAnalyzeSelectedCandidate={analyzeSelectedCandidate}
            scanResultObject={analysis?.scanResultObject ?? null}
            secondhand={analysis?.secondhand ?? null}
            sneakerReference={analysis?.sneakerReference ?? null}
            scanImageUri={activeResultImageUri}
            // Same report target as ScanResultV2 above.
            scanSourceId={savedScanId ?? savedMultiItemScanId ?? photo?.qaFixtureName ?? null}
            scanSourceType="live_scan"
            onDismiss={dismissResult}
            onAddToDressingRoom={dressingRoomsEnabled ? () => setScanRoomModalVisible(true) : undefined}
            overlay={addScanToRoomModal}
          />
        )
      )}

      {status === 'result' && isReturningToElise && (
        <View style={styles.returningOverlay}>
          <ActivityIndicator size="small" color={COLORS.activeVision} />
          <Text style={styles.returningText}>Returning to Elise…</Text>
        </View>
      )}

      {resultSurfaceVisible ? null : addScanToRoomModal}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.obsidian,
  },
  brandTitle: {
    ...TYPOGRAPHY.brand,
    color: COLORS.textInverse,
    textShadowColor: COLORS.darkOverlay,
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  subtitle: {
    ...TYPOGRAPHY.subtitle,
    marginTop: SPACING.xs,
    color: COLORS.chromeMist,
  },
  caption: {
    ...TYPOGRAPHY.caption,
    marginTop: SPACING.sm,
    color: COLORS.chromeMist,
    textShadowColor: 'rgba(0, 0, 0, 0.42)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  scanSafetyText: {
    ...TYPOGRAPHY.caption,
    marginTop: SPACING.xs,
    maxWidth: 260,
    color: COLORS.chromeMist,
    fontSize: 10,
    lineHeight: 15,
    letterSpacing: 0.8,
    textShadowColor: 'rgba(0, 0, 0, 0.48)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  scanSignalBadge: {
    alignSelf: 'flex-start',
    marginTop: SPACING.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.darkOverlay,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.darkOverlayBorder,
  },
  scanSignalText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.activeVision,
    fontSize: 10,
    letterSpacing: 1.5,
  },
  infoText: {
    ...TYPOGRAPHY.body,
    color: COLORS.chromeMist,
    textAlign: 'center',
    marginTop: SPACING.lg,
  },
  processingText: {
    ...TYPOGRAPHY.title,
    color: COLORS.textInverse,
    textAlign: 'center',
    marginTop: SPACING.md,
  },
  processingCaption: {
    ...TYPOGRAPHY.body,
    color: COLORS.chromeMist,
    textAlign: 'center',
    marginTop: SPACING.sm,
  },
  errorText: {
    ...TYPOGRAPHY.bodyStrong,
    color: COLORS.error,
    textAlign: 'center',
    marginBottom: SPACING.md,
    paddingHorizontal: SPACING.md,
  },
  devWarning: {
    ...TYPOGRAPHY.caption,
    color: COLORS.warning,
    textAlign: 'center',
    marginBottom: SPACING.sm,
  },
  actionButtonBase: {
    minWidth: BUTTONS.minWidth,
    minHeight: BUTTONS.height,
    maxWidth: '100%',
    paddingHorizontal: BUTTONS.horizontalPadding,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  actionButtonText: {
    ...TYPOGRAPHY.cta,
    textAlign: 'center',
  },
  primaryButton: {
    backgroundColor: COLORS.accent,
  },
  primaryButtonText: {
    color: BUTTONS.primaryText,
  },
  secondaryButton: {
    backgroundColor: COLORS.surfaceCard,
    borderWidth: 1,
    borderColor: BUTTONS.secondaryBorder,
  },
  secondaryButtonText: {
    color: BUTTONS.secondaryText,
  },
  tertiaryButton: {
    backgroundColor: 'transparent',
  },
  tertiaryButtonText: {
    color: COLORS.chromeMist,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  centerContent: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: LAYOUT.screenPadding,
  },
  cameraScreen: {
    flex: 1,
    backgroundColor: COLORS.obsidian,
  },
  camera: {
    flex: 1,
  },
  cameraStage: {
    flex: 1,
  },
  cameraOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 10,
    elevation: 10,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: LAYOUT.screenPadding,
    paddingTop: LAYOUT.safeTop,
  },
  viewfinderOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  viewfinderFrame: {
    width: viewfinder.width,
    aspectRatio: viewfinder.aspectRatio,
    position: 'relative',
    overflow: 'hidden',
  },
  scanningLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: viewfinder.scanningLineHeight,
    backgroundColor: COLORS.scanCyan,
    borderRadius: viewfinder.scanningLineHeight / 2,
    shadowColor: COLORS.activeVision,
    shadowOpacity: 0.42,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 0 },
  },
  corner: {
    position: 'absolute',
    width: viewfinder.cornerArmLength,
    height: viewfinder.cornerArmLength,
    borderColor: COLORS.hudLine,
  },
  topLeft: {
    top: 0,
    left: 0,
    borderTopWidth: viewfinder.cornerStroke,
    borderLeftWidth: viewfinder.cornerStroke,
  },
  topRight: {
    top: 0,
    right: 0,
    borderTopWidth: viewfinder.cornerStroke,
    borderRightWidth: viewfinder.cornerStroke,
  },
  bottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: viewfinder.cornerStroke,
    borderLeftWidth: viewfinder.cornerStroke,
  },
  bottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: viewfinder.cornerStroke,
    borderRightWidth: viewfinder.cornerStroke,
  },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    elevation: 20,
    paddingBottom: LAYOUT.cameraFooterPaddingBottom,
    paddingTop: LAYOUT.cameraFooterPaddingTop,
    alignItems: 'center',
    backgroundColor: COLORS.darkOverlay,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.darkOverlayBorder,
  },
  textScanEntry: {
    alignSelf: 'center',
    marginBottom: SPACING.md,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: COLORS.champagneGold,
    backgroundColor: 'rgba(9, 7, 13, 0.42)',
    minHeight: 36,
    justifyContent: 'center',
  },
  textScanEntryText: {
    ...TYPOGRAPHY.caption,
    fontSize: 12,
    letterSpacing: 1.6,
    color: COLORS.textInverse,
  },
  privacyFooter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: LAYOUT.cameraFooterPaddingBottom + 112,
    zIndex: 21,
    elevation: 21,
    alignItems: 'center',
    paddingVertical: SPACING.sm,
  },
  privacyFooterText: {
    ...TYPOGRAPHY.caption,
    fontSize: 11,
    letterSpacing: 1.2,
    color: COLORS.chromeMist,
    opacity: 0.86,
    textShadowColor: 'rgba(0, 0, 0, 0.48)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
    textTransform: 'uppercase',
  },
  previewScreen: {
    flex: 1,
    backgroundColor: COLORS.obsidian,
  },
  previewHeader: {
    paddingHorizontal: LAYOUT.screenPadding,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.darkOverlayBorder,
    backgroundColor: COLORS.obsidian,
    marginBottom: SPACING.sm,
  },
  previewHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
  },
  previewHeaderLeft: {
    flex: 1,
  },
  homeButton: {
    borderRadius: RADIUS.pill,
    borderWidth: 1.5,
    borderColor: LUXURY.colors.goldBrushed,
    backgroundColor: LUXURY.colors.pearl,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    minHeight: 36,
    justifyContent: 'center',
    alignItems: 'center',
    ...SHADOWS.editorialSmall,
  },
  homeButtonText: {
    ...TYPOGRAPHY.caption,
    fontSize: 11,
    letterSpacing: 1.2,
    color: LUXURY.colors.plumDeep,
    textTransform: 'uppercase',
  },
  homeButtonV1: {
    position: 'absolute',
    top: LAYOUT.safeTop + SPACING.lg,
    left: LAYOUT.screenPadding,
    zIndex: 30,
    elevation: 30,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.darkOverlay,
    borderWidth: 1.5,
    borderColor: LUXURY.colors.goldBrushed,
    ...SHADOWS.darkFloat,
  },
  homeButtonV1Text: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textInverse,
  },
  previewContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.lg,
    position: 'relative',
  },
  preview: {
    width: '100%',
    // Inert on phones; stops the captured garment from being aspect-cropped
    // across a full iPad width on regular-width windows.
    maxWidth: MEDIA_MAX_WIDTH,
    alignSelf: 'center',
    height: LAYOUT.previewHeight,
    resizeMode: 'cover',
    borderRadius: LAYOUT.previewRadius,
  },
  previewFallback: {
    width: '100%',
    maxWidth: MEDIA_MAX_WIDTH,
    alignSelf: 'center',
    height: LAYOUT.previewHeight,
    borderRadius: LAYOUT.previewRadius,
    backgroundColor: COLORS.graphiteRaised,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: LAYOUT.screenPadding,
  },
  actionsContainer: {
    minHeight: LAYOUT.actionsMinHeight,
    paddingHorizontal: LAYOUT.screenPadding,
    paddingBottom: LAYOUT.screenPadding,
    justifyContent: 'flex-start',
    gap: SPACING.sm,
    // Inert on phones; keeps scanner CTAs a reachable width instead of
    // stretching them across a regular-width iPad window.
    width: '100%',
    maxWidth: MODAL_MAX_WIDTH,
    alignSelf: 'center',
  },
  processingPanel: {
    minHeight: LAYOUT.actionsMinHeight - SPACING.lg,
    borderRadius: LOADING.panelRadius,
    backgroundColor: COLORS.graphiteRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.graphiteLine,
    padding: LOADING.panelPadding,
    justifyContent: 'center',
    alignItems: 'center',
  },
  processingIndicatorSlot: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  processingIndicatorHalo: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: COLORS.scanCyan,
    backgroundColor: COLORS.darkOverlay,
  },
  nonFashionPanel: {
    borderRadius: LOADING.panelRadius,
    backgroundColor: COLORS.graphiteRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.graphiteLine,
    padding: LOADING.panelPadding,
    gap: SPACING.sm,
  },
  nonFashionTitle: {
    ...TYPOGRAPHY.bodyStrong,
    color: COLORS.scanCyan,
    textAlign: 'center',
    letterSpacing: 1.6,
  },
  nonFashionBody: {
    ...TYPOGRAPHY.body,
    color: COLORS.chromeMist,
    textAlign: 'center',
  },
  qaPanel: {
    position: 'absolute',
    left: SPACING.md,
    right: SPACING.md,
    bottom: SPACING.md,
    zIndex: 80,
    elevation: 80,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.graphiteLine,
    backgroundColor: COLORS.obsidianSoft,
    padding: SPACING.md,
  },
  qaTitle: {
    ...TYPOGRAPHY.caption,
    color: COLORS.scanCyan,
    marginBottom: SPACING.xs,
  },
  qaText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.chromeMist,
    marginBottom: 2,
  },
  qaFixtureGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.xs,
    marginTop: SPACING.sm,
  },
  qaFixtureButton: {
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.graphiteLine,
    backgroundColor: COLORS.graphiteRaised,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
  },
  qaFixtureButtonDisabled: {
    opacity: 0.45,
  },
  qaFixtureText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textInverse,
  },
  errorToast: {
    position: 'absolute',
    top: TOAST.top,
    left: LAYOUT.screenPadding,
    right: LAYOUT.screenPadding,
    backgroundColor: TOAST.backgroundColor,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.darkOverlayBorder,
    borderRadius: TOAST.borderRadius,
    paddingVertical: TOAST.paddingVertical,
    paddingHorizontal: TOAST.paddingHorizontal,
    alignItems: 'center',
  },
  errorToastText: {
    ...TYPOGRAPHY.bodyStrong,
    color: COLORS.errorSoft,
    textAlign: 'center',
  },
  // "Saved to Style Library" toast — bottom of screen, above PerceptionLayer
  savedToast: {
    position: 'absolute',
    bottom: 96,
    left: LAYOUT.screenPadding,
    right: LAYOUT.screenPadding,
    backgroundColor: TOAST.backgroundColor,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.darkOverlayBorder,
    borderRadius: TOAST.borderRadius,
    paddingVertical: TOAST.paddingVertical,
    paddingHorizontal: TOAST.paddingHorizontal,
    alignItems: 'center',
    zIndex: 55,
    elevation: 55,
  },
  savedToastText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.success,
  },
  // Library entry button — top-right of camera screen
  // top uses LAYOUT.safeTop which is now Platform-aware (56dp Android / 44dp iOS)
  // to clear the Pixel 8 Pro status-bar + punch-hole cutout (≈50dp).
  libraryButton: {
    position: 'absolute',
    top: LAYOUT.safeTop + SPACING.lg,
    right: LAYOUT.screenPadding,
    zIndex: 30,
    elevation: 30,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.darkOverlay,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.darkOverlayBorder,
    ...SHADOWS.darkFloat,
  },
  libraryButtonText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textInverse,
  },
  qaToggleButton: {
    position: 'absolute',
    top: LAYOUT.safeTop + SPACING.xl + 92,
    right: LAYOUT.screenPadding,
    zIndex: 30,
    elevation: 30,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.darkOverlay,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.darkOverlayBorder,
  },
  qaToggleButtonText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textInverse,
  },
  roomsButton: {
    position: 'absolute',
    top: LAYOUT.safeTop + SPACING.lg + 44,
    right: LAYOUT.screenPadding,
    zIndex: 30,
    elevation: 30,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.darkOverlay,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.darkOverlayBorder,
    ...SHADOWS.darkFloat,
  },
  v2CapturingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: LUXURY.colors.ivory,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.md,
  },
  v2CapturingText: {
    ...LUXURY.typography.body,
    color: LUXURY.colors.plum,
  },
  returningOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: LUXURY.colors.ivory,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.md,
  },
  returningText: {
    ...LUXURY.typography.body,
    color: LUXURY.colors.plum,
  },
});
