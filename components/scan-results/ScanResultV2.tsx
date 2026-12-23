import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  Animated,
  PanResponder,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useResponsiveLayout } from '../../hooks/useResponsiveLayout';
import { useFeatureFreeze } from '../../hooks/useFeatureFreeze';
import {
  COLORS,
  LUXURY,
  LAYOUT,
  MOTION,
  RADIUS,
  SHADOWS,
  SPACING,
  TYPOGRAPHY,
  card,
} from '../../constants/theme';
import { ScanResultHero } from './ScanResultHero';
import { StyleMatchPanel } from './StyleMatchPanel';
import { StyleAnalysisSection } from './StyleAnalysisSection';
import { SimilarFindsShelf } from './SimilarFindsShelf';
import { PurchaseOptionsPanel } from './PurchaseOptionsPanel';
import { MultiItemCommerceSection } from './MultiItemCommerceSection';
import { VtoOutfitTransferEntry } from '../vto/VtoOutfitTransferEntry';
import type { ItemCommerceCard } from '../../services/multiItemCommerce';
import { isCandidateConfirmationStep } from '../../services/scanResultStep';
import { ScanResultActionRow } from './ScanResultActionRow';
import { ResultSurfaceModal, useNavigationHeldByTryOn } from './ResultSurfaceModal';
import { EmptyStateCard } from '../luxury/EmptyStateCard';
import { mapLegacyToV2 } from './types';
import type { LegacyAnalysisData, ProductMatch, ScanResultV2 } from './types';
import { MULTI_IMAGE_SCANNER_ENABLED, SCAN_RESULTS_DEMO_UI_ENABLED } from '../../constants/featureFlags';
import { ScanResultUtilityFooter } from '../free-tier/ScanResultUtilityFooter';
import { getDemoScanResultV2 } from '../../data/scan-results-demo';
import { resolvePurchaseShelfMode } from '../AnalysisCard';
import { BlackOwnedDiscoveryShelf } from './BlackOwnedDiscoveryShelf';
import { useBlackOwnedDiscovery } from '../../hooks/useBlackOwnedDiscovery';
import {
  buildBlackOwnedDiscoveryInput,
  discoveryRequestKey,
  displayableSecondary,
  isPrimaryCommerceSettled,
  primaryIdentities,
  primaryOwnershipById,
} from '../../services/blackOwnedDiscoveryHost';
import {
  MultiItemResultNavigator,
  type MultiItemNavigatorMode,
  type MultiItemResultSummary,
} from './MultiItemResultNavigator';
import type {
  CandidateReviewDescriptor,
  ScanItemQueueState,
} from '../../services/multiImageScan';

// Sheet metrics derive from the live window (see useResponsiveLayout inside
// the component) so rotation and split-view resizes never animate from a
// stale offset.
const SIMILAR_SCROLL_TOP_OFFSET = 20;

/**
 * Height to reserve for the sticky action row BEFORE it has been measured.
 *
 * Two wrapped lines of 48pt buttons + the 8pt gap between them + the row's own
 * 12pt top padding. Four actions wrap to two lines on a narrow screen, and this
 * is the only frame where a too-small estimate is visible as the last item
 * sitting behind the bar. Excludes the safe-area inset, which the caller adds.
 */
const ESTIMATED_ACTION_ROW_HEIGHT = 48 * 2 + SPACING.sm + SPACING.md;

function isRenderableSimilarFind(product: ProductMatch | null | undefined): product is ProductMatch {
  if (!product) return false;

  const id = product.id?.trim() ?? '';
  const title = product.title?.trim() ?? '';
  const genericTitle = title.toLowerCase() === 'similar style';
  const hasSpecificTitle = title.length > 0 && !genericTitle;
  const hasStableIdentifier = id.length > 0 && !/^similar-\d+$/.test(id);

  return Boolean(
    hasSpecificTitle ||
      hasStableIdentifier ||
      product.imageUrl?.trim() ||
      product.productUrl?.trim() ||
      product.brand?.trim() ||
      product.retailer?.trim() ||
      product.priceLabel?.trim()
  );
}

interface ScanResultV2Props {
  /** Legacy analysis data from the current scan pipeline. */
  analysis?: LegacyAnalysisData | null;
  /** URI of the captured scan image. */
  scanImageUri?: string | null;
  /**
   * Persisted identity of this scan (the Recent Scan id, or the QA fixture name).
   * It is the target of the style-analysis Report control; null hides that control.
   */
  scanSourceId?: string | null;
  /** Called when the user dismisses the result (e.g., "Scan Again"). */
  onDismiss: () => void;
  /** Called to save the scan to the Style Library. */
  onSaveToLibrary?: () => void;
  /** Optional label for the save/library action. */
  saveActionLabel?: string;
  /** Called to add the scan to a Dressing Room. */
  onAddToDressingRoom?: () => void;
  /** The "Add to Closet" control for the identified garment on screen. */
  closetAction?: React.ReactNode;
  /**
   * Rendered as the LAST child inside this surface's own native Modal. The
   * "Add to Dressing Room" sheet is mounted through here, never beside the Modal:
   * on iOS a sibling Modal is refused (see ResultSurfaceModal).
   */
  overlay?: React.ReactNode;
  /** The save button now opens Recent Scans instead of saving. */
  saveOpensScreen?: boolean;
  /** Called to navigate to StyleChat. */
  onAskStyleChat?: () => void;
  /** Called to scroll to / focus Similar Finds. */
  onFindSimilar?: () => void;
  /**
   * v127 (P1-B): deferred commerce lifecycle for the CURRENTLY DISPLAYED
   * item. Undefined/'idle' leaves the Purchase Options panel exactly as it
   * behaves without this prop — hidden when there is no data. 'pending'/
   * 'error' additionally show the panel (with its own governed treatment)
   * only while still empty; once options arrive they always win.
   */
  commerceStatus?: 'idle' | 'pending' | 'success' | 'empty' | 'error';
  /** Present only when a failed deferred fetch is retryable. */
  onRetryCommerce?: () => void;
  /**
   * Build 32: one commerce card per detected multi-item candidate, populated
   * independently of the single-selection commerceStatus/purchaseOptions
   * above. Empty array leaves this section absent, same as omitting the prop.
   */
  multiItemCommerce?: ItemCommerceCard[];
  multiItemCommerceStatus?: 'idle' | 'pending' | 'ready';
  onRetryMultiItemCommerce?: () => void;
  selectedCandidateId?: string | null;
  onSelectCandidate?: (candidateId: string) => void;
  onAnalyzeSelectedCandidate?: (candidateId: string) => void;
  /** Restored multi-image progressive result navigator. */
  multiItem?: {
    imageCount: number;
    items: ReadonlyArray<MultiItemResultSummary>;
    selectedItemId: string;
    savedItemIds?: ReadonlySet<string>;
    onSelectItem: (itemId: string) => void;
    onSaveAll?: () => void;
    saveAllDisabled?: boolean;
    onAddAllToDressingRoom?: () => void;
    onResumeQueue?: () => void;
    onRetryPartialItem?: () => void;
    onRetryFailedItems?: () => void;
    failedCount?: number;
    resumeCount?: number;
    otherCandidates?: ReadonlyArray<CandidateReviewDescriptor>;
    onExploreCandidate?: (candidateId: string) => void;
    itemStates?: Readonly<Record<string, ScanItemQueueState>>;
    queueNotice?: string | null;
  };
  /** Restored deliberate multi-select review surface; no provider work occurs here. */
  candidateReview?: {
    stage: 'review' | 'processing';
    imageCount: number;
    candidates: ReadonlyArray<CandidateReviewDescriptor>;
    selectedCandidateIds: ReadonlyArray<string>;
    itemStates?: Readonly<Record<string, ScanItemQueueState>>;
    onToggleCandidate: (candidateId: string) => void;
    onConfirmSelection: () => void;
    detectionNotice?: string | null;
    queueNotice?: string | null;
  };
  testID?: string;
}

/**
 * #612: on a deferred scan, "No shopping options found." may only follow a
 * search the backend completed empty ('empty'). Before that search is
 * dispatched nothing has run, so there is no empty result to report; the
 * multi-item section carries the deferred state and its Find Matches action.
 * Same NOT_STARTED rule as resolveShelfCommerceState (services/commerceShelfState.ts).
 * Non-deferred scans reach this surface as 'idle' after their inline search,
 * so their empty treatment is unchanged.
 */
export function isDeferredSearchNotStarted(
  commerceDeferred: boolean,
  optionsCount: number,
  commerceStatus: string | undefined,
): boolean {
  return commerceDeferred && optionsCount === 0
    && commerceStatus !== 'pending' && commerceStatus !== 'error' && commerceStatus !== 'empty';
}

/**
 * Scan Results V2 — premium scan-to-commerce result page.
 *
 * - Wraps legacy analysis data into the V2 shape for forward-compat rendering.
 * - Supports future backend fields (similarFinds, purchaseOptions, confidence, etc.).
 * - Falls back to prepared empty states when product data is missing.
 * - Preserves all existing app behaviors (save, dressing room, StyleChat).
 */
export function ScanResultV2({
  analysis,
  scanImageUri,
  scanSourceId,
  onDismiss,
  onSaveToLibrary,
  saveActionLabel,
  saveOpensScreen,
  onAddToDressingRoom,
  closetAction,
  overlay,
  onAskStyleChat,
  onFindSimilar,
  commerceStatus = 'idle',
  onRetryCommerce,
  multiItemCommerce,
  multiItemCommerceStatus = 'idle',
  onRetryMultiItemCommerce,
  selectedCandidateId,
  onSelectCandidate,
  onAnalyzeSelectedCandidate,
  multiItem,
  candidateReview,
  testID,
}: ScanResultV2Props) {
  const navigationHeld = useNavigationHeldByTryOn();
  const insets = useSafeAreaInsets();
  const {
    height: windowHeight,
    modalMaxWidth,
    usesResultsWorkspace: workspace,
    resultsWorkspaceMaxWidth,
    resultsWorkspaceMediaWidth,
  } = useResponsiveLayout();
  const fromY = windowHeight * 0.36;
  const router = useRouter();

  // Map legacy data into V2 shape
  let v2Data: ScanResultV2 | null = mapLegacyToV2(analysis, scanImageUri);

  // Demo data override (dev-only, gated)
  if (
    SCAN_RESULTS_DEMO_UI_ENABLED &&
    !analysis?.confirmationCandidates?.length &&
    !v2Data?.similarFinds
  ) {
    const demo = getDemoScanResultV2(v2Data ?? undefined);
    v2Data = {
      ...demo,
      ...v2Data,
      similarFinds: demo.similarFinds,
      purchaseOptions: v2Data?.purchaseOptions ?? demo.purchaseOptions,
    };
  }

  const translateY = React.useRef(new Animated.Value(fromY)).current;
  const opacity = React.useRef(new Animated.Value(0)).current;
  const isExiting = React.useRef(false);
  const scrollViewRef = React.useRef<ScrollView>(null);
  const [actionRowHeight, setActionRowHeight] = React.useState(0);
  // Held here, above the Modal: the panel unmounts when the result steps aside.
  const [refinement, setRefinement] = React.useState<import('./ScanReviewPanel').ScanRefinement>();
  const [similarFindsTarget, setSimilarFindsTarget] = React.useState<{
    key: string;
    y: number;
  } | null>(null);
  const confirmationCandidates = Array.isArray(analysis?.confirmationCandidates)
    ? analysis.confirmationCandidates
    : [];
  const activeCandidateId = selectedCandidateId ?? confirmationCandidates[0]?.id ?? null;
  // The selected garment's result keeps the candidate list for display but is
  // no longer the "choose a garment" step (see services/scanResultStep.ts).
  const isConfirmationStep = isCandidateConfirmationStep({
    candidateCount: confirmationCandidates.length,
    selectedItemResult: analysis?.selectedItemResult === true,
  });
  const multiItemCommerceByCandidateId = React.useMemo(() => {
    const map = new Map<string, ItemCommerceCard>();
    for (const card of multiItemCommerce ?? []) map.set(card.candidateId, card);
    return map;
  }, [multiItemCommerce]);

  const runExit = () => {
    if (isExiting.current) return;
    isExiting.current = true;

    Animated.parallel([
      Animated.timing(translateY, {
        toValue: fromY,
        duration: MOTION.exitDuration,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: MOTION.exitDuration,
        useNativeDriver: true,
      }),
    ]).start(onDismiss);
  };

  const panResponder = React.useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, gesture) => gesture.dy > SPACING.md,
      onPanResponderRelease: (_, gesture) => {
        if (gesture.vy > 0.3 || gesture.dy > 80) runExit();
      },
    })
  ).current;

  React.useEffect(() => {
    translateY.setValue(fromY);
    opacity.setValue(0);
    isExiting.current = false;

    Animated.parallel([
      Animated.timing(translateY, {
        toValue: 0,
        duration: MOTION.enterDuration,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: MOTION.enterDuration,
        useNativeDriver: true,
      }),
    ]).start();
  }, [translateY, opacity]);

  // Build title from available metadata
  const title = v2Data?.title || 'Fashion Item';

  // v127 (P1-B): the live commerce status/retry contract must be evaluated
  // on THIS surface — it previously existed only on the AnalysisCard
  // fallback, which SCAN_RESULTS_V2_UI_ENABLED makes unreachable in every
  // governed profile. Same precedence as AnalysisCard, including the
  // remote priceDiscovery kill-switch.
  const { isFeatureEnabled, isLoading: featureFreezeLoading } = useFeatureFreeze();
  const priceDiscoveryEnabled = !featureFreezeLoading && isFeatureEnabled('priceDiscovery');
  const commerceOptionsCount = Array.isArray(v2Data?.purchaseOptions)
    ? v2Data.purchaseOptions.length
    : 0;
  const detail = analysis?.scanReview && !isConfirmationStep
    ? require('./ScanReviewPanel') as typeof import('./ScanReviewPanel') : null;
  const purchaseShelfMode = resolvePurchaseShelfMode(
    commerceOptionsCount,
    priceDiscoveryEnabled,
    commerceStatus,
  );
  const deferredSearchNotStarted = isDeferredSearchNotStarted(
    Boolean(analysis?.commerceDeferred),
    commerceOptionsCount,
    commerceStatus,
  );

  const renderableSimilarFinds = Array.isArray(v2Data?.similarFinds)
    ? v2Data.similarFinds.filter(isRenderableSimilarFind)
    : [];
  const similarFindsKey = renderableSimilarFinds.map((product) => product.id).join('|');
  const hasRenderableSimilarFinds = renderableSimilarFinds.length >= 2;
  const similarFindsTargetReady =
    hasRenderableSimilarFinds && similarFindsTarget?.key === similarFindsKey;

  /**
   * Will the sticky action row render anything?
   *
   * Mirrors this screen's own ScanResultActionRow props, and must keep
   * mirroring them: the next-step prompt is framing FOR these actions, so a
   * prompt shown without them asks a question the screen cannot answer. The
   * confirmation step withholds every action except Find Matches, which is the
   * case the Android line does not have.
   */
  const hasStickyActions =
    (!isConfirmationStep &&
      (typeof onSaveToLibrary === 'function' ||
        typeof onAskStyleChat === 'function' ||
        typeof onAddToDressingRoom === 'function')) ||
    (isConfirmationStep
      ? typeof onAnalyzeSelectedCandidate === 'function'
      : similarFindsTargetReady);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      onDismiss();
    }
  };

  const handleFindSimilar = React.useCallback(() => {
    if (!similarFindsTargetReady || !similarFindsTarget) {
      return;
    }

    scrollViewRef.current?.scrollTo({ y: similarFindsTarget.y, animated: true });

    // Keep any external handler contract intact.
    onFindSimilar?.();
  }, [onFindSimilar, similarFindsTarget, similarFindsTargetReady]);

  const handleViewAllSimilar = handleFindSimilar;
  const handleFindCandidateMatches = React.useCallback(() => {
    if (!activeCandidateId) return;
    onAnalyzeSelectedCandidate?.(activeCandidateId);
  }, [activeCandidateId, onAnalyzeSelectedCandidate]);

  // Secondary discovery: independent of, and strictly after, primary commerce.
  // It never alters primary order, identity or classification; it only adds a
  // separate shelf below and badges keyed by primary product id. Shares the
  // priceDiscovery kill switch; server flags remain authoritative.
  const discoveryPrimary = primaryIdentities(renderableSimilarFinds, v2Data?.purchaseOptions);
  const discoveryInput = buildBlackOwnedDiscoveryInput(analysis, discoveryPrimary);
  const discovery = useBlackOwnedDiscovery(discoveryInput, discoveryRequestKey(discoveryInput), {
    enabled: priceDiscoveryEnabled && !SCAN_RESULTS_DEMO_UI_ENABLED && !candidateReview,
    primarySettled: isPrimaryCommerceSettled(analysis, commerceStatus),
  });
  const ownershipById = primaryOwnershipById(discovery, discoveryPrimary.map((p) => p.id));
  const secondaryShelf = displayableSecondary(discovery, discoveryPrimary);
  const selectedReviewCount = candidateReview?.selectedCandidateIds.length ?? 0;
  const reviewCtaLabel = selectedReviewCount === 0
    ? 'Select items to match'
    : selectedReviewCount === 1
      ? 'Find Matches for 1 Item'
      : `Find Matches for ${selectedReviewCount} Items`;
  const reviewCtaDisabled =
    selectedReviewCount === 0 || candidateReview?.stage === 'processing';

  // Restored deliberate multi-image review/processing surface. Provider calls
  // begin only after the explicit count-aware CTA.
  if (candidateReview) {
    const navigatorMode: MultiItemNavigatorMode =
      candidateReview.stage === 'processing' ? 'processing' : 'review';
    return (
      <ResultSurfaceModal onRequestClose={runExit}>
        <View style={styles.backdrop} pointerEvents="box-none">
          <Animated.View
            testID={testID ?? 'scan-result-v2-review'}
            style={[
              styles.cardWrap,
              {
                width: '100%',
                maxWidth: modalMaxWidth,
                alignSelf: 'center',
                marginBottom: Math.max(LAYOUT.modalBottomPadding, insets.bottom + SPACING.lg),
                transform: [{ translateY }],
                opacity,
              },
            ]}
          >
            <View style={[styles.card, { maxHeight: windowHeight * 0.92 }]}>
              <ScrollView
                bounces={false}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={[
                  styles.cardInner,
                  { paddingBottom: 120 + Math.max(insets.bottom, SPACING.md) },
                ]}
              >
                <View style={styles.header}>
                  <Text style={styles.brandTitle}>K SCAN AI</Text>
                  <Text style={styles.statusLabel}>
                    {candidateReview.stage === 'processing'
                      ? 'FINDING YOUR MATCHES'
                      : 'CHOOSE YOUR ITEMS'}
                  </Text>
                  <TouchableOpacity
                    onPress={handleBack}
                    activeOpacity={0.78}
                    accessibilityRole="button"
                    accessibilityLabel="Go back"
                    style={styles.backButton}
                  >
                    <Text style={styles.backButtonText}>←</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.divider}>
                  <Text style={styles.dividerText}>✧</Text>
                </View>

                <MultiItemResultNavigator
                  mode={navigatorMode}
                  imageCount={candidateReview.imageCount}
                  candidates={candidateReview.candidates}
                  selectedCandidateIds={candidateReview.selectedCandidateIds}
                  itemStates={candidateReview.itemStates}
                  onToggleCandidate={candidateReview.onToggleCandidate}
                  detectionNotice={candidateReview.detectionNotice}
                  queueNotice={candidateReview.queueNotice}
                />
              </ScrollView>

              <View
                style={[
                  styles.reviewCtaWrap,
                  { paddingBottom: Math.max(SPACING.md, insets.bottom) },
                ]}
              >
                <TouchableOpacity
                  onPress={reviewCtaDisabled ? undefined : candidateReview.onConfirmSelection}
                  disabled={reviewCtaDisabled}
                  activeOpacity={0.86}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: reviewCtaDisabled }}
                  accessibilityLabel={reviewCtaLabel}
                  style={[styles.reviewCta, reviewCtaDisabled && styles.reviewCtaDisabled]}
                  testID="candidate-review-cta"
                >
                  <Text style={styles.reviewCtaText}>{reviewCtaLabel.toUpperCase()}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </Animated.View>
        </View>
      </ResultSurfaceModal>
    );
  }

  // If no meaningful data at all, show empty state
  if (!v2Data) {
    return (
      <Modal transparent animationType="none" onRequestClose={runExit}>
        <View style={styles.backdrop} pointerEvents="box-none">
          <Animated.View
            style={[
              styles.cardWrap,
              {
                width: '100%',
                maxWidth: modalMaxWidth,
                alignSelf: 'center',
                marginBottom: Math.max(LAYOUT.modalBottomPadding, insets.bottom + SPACING.lg),
                transform: [{ translateY }],
                opacity,
              },
            ]}
          >
            <View style={[styles.card, { maxHeight: windowHeight * 0.92 }]}>
              <ScrollView
                bounces={false}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={styles.cardInner}
              >
                <EmptyStateCard
                  title="Scan result unavailable"
                  // The body says what to expect next, not the title again.
                  // "Your scan data could not be loaded" restated the heading
                  // and left the user with nothing they did not already know.
                  subtitle="Nothing was saved, so you can scan this item again."
                  action={{
                    label: 'Scan Again',
                    onPress: runExit,
                    accessibilityLabel: 'Scan again',
                  }}
                />
              </ScrollView>
            </View>
          </Animated.View>
        </View>
      </Modal>
    );
  }

  // Shared between the phone sheet and the iPad results workspace so both
  // layouts render the exact same elements (one source of truth).
  const detectedItemsSection = confirmationCandidates.length > 0 ? (
    <View style={styles.section} testID="outfit-confirmation-candidates">
      <Text style={styles.candidateEyebrow}>Detected Items</Text>
      <View style={styles.candidateList}>
        {confirmationCandidates.map((candidate) => {
          const selected = activeCandidateId === candidate.id;
          return (
            <TouchableOpacity
              key={candidate.id}
              testID={`outfit-candidate-${candidate.id}`}
              style={[
                styles.candidateButton,
                selected ? styles.candidateButtonSelected : null,
              ]}
              onPress={() => onSelectCandidate?.(candidate.id)}
              activeOpacity={0.84}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${selected ? 'Deselect' : 'Select'} ${candidate.label}${typeof candidate.sourceImageIndex === 'number' ? ` from image ${candidate.sourceImageIndex + 1}` : ''}`}
            >
              <Text
                style={[
                  styles.candidateLabel,
                  selected ? styles.candidateLabelSelected : null,
                ]}
                numberOfLines={1}
              >
                {candidate.label}
              </Text>
              <Text
                style={[
                  styles.candidateMeta,
                  selected ? styles.candidateMetaSelected : null,
                ]}
                numberOfLines={1}
              >
                {typeof candidate.sourceImageIndex === 'number'
                  ? `Image ${candidate.sourceImageIndex + 1} · `
                  : ''}
                {candidate.category} - {candidate.subtype}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  ) : null;

  // Style Match Summary
  const styleMatchSection = (
    <View style={styles.section}>
      <StyleMatchPanel
        title={title}
        category={v2Data.category}
        color={v2Data.color}
        silhouette={v2Data.silhouette}
        material={v2Data.material}
        pattern={v2Data.pattern}
        confidence={v2Data.confidence}
        styleTags={v2Data.styleTags}
      />
    </View>
  );

  return (
    <ResultSurfaceModal onRequestClose={runExit} overlay={overlay}>
      <View style={styles.backdrop} pointerEvents="box-none">
        <Animated.View
          testID={testID ?? 'scan-result-v2'}
          style={[
            styles.cardWrap,
            {
              // Inert on phones; caps and centers the sheet on regular-width
              // iPad windows so it never spans the full 1024-1366pt surface.
              // Wide iPad windows get the two-pane results workspace instead
              // of a phone-width column floating in empty space.
              width: '100%',
              maxWidth: workspace ? resultsWorkspaceMaxWidth : modalMaxWidth,
              alignSelf: 'center',
              marginBottom: Math.max(LAYOUT.modalBottomPadding, insets.bottom + SPACING.lg),
              transform: [{ translateY }],
              opacity,
            },
          ]}
          {...panResponder.panHandlers}
        >
          <View style={styles.glow} pointerEvents="none" />

          <View style={[styles.card, { maxHeight: windowHeight * 0.92 }]}>
            <ScrollView
              ref={scrollViewRef}
              bounces={false}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.cardInner,
                {
                  // Clear the absolutely-positioned action row.
                  //
                  // The measured height ALREADY contains the row's own bottom
                  // inset padding, so the inset is only added while no
                  // measurement exists yet — adding it to a measured height
                  // double-counts it and leaves a dead gap under the content.
                  //
                  // The pre-measurement estimate has to cover the row WRAPPED to
                  // two lines, which is what four actions do on a narrow screen.
                  // The old floor of 100 was under a single line plus its inset,
                  // so the last item sat behind the bar until onLayout landed.
                  paddingBottom:
                    (actionRowHeight > 0
                      ? actionRowHeight
                      : ESTIMATED_ACTION_ROW_HEIGHT + Math.max(insets.bottom, SPACING.md)) +
                    SPACING.xl,
                },
              ]}
            >
              {/* Header */}
              <View style={styles.header}>
                <Text style={styles.brandTitle}>K SCAN AI</Text>
                <Text style={styles.statusLabel}>SCAN ANALYSIS COMPLETE</Text>
                <TouchableOpacity
                  onPress={handleBack}
                  activeOpacity={0.78}
                  accessibilityRole="button"
                  accessibilityLabel="Go back"
                  style={styles.backButton}
                >
                  <Text style={styles.backButtonText}>←</Text>
                </TouchableOpacity>
              </View>

              {/* Gold sparkle divider */}
              <View style={styles.divider}>
                <Text style={styles.dividerText}>✧</Text>
              </View>

              {multiItem ? (
                <MultiItemResultNavigator mode="results" {...multiItem} />
              ) : null}

              {workspace ? (
                /* iPad results workspace: the scanned garment on the left, its
                   detected items and style match on the right. These are the
                   same elements the phone sheet renders; only the arrangement
                   changes. */
                <View style={styles.workspaceRow} testID="scan-result-workspace">
                  <ScanResultHero
                    imageUri={scanImageUri}
                    category={v2Data.category}
                    confidence={v2Data.confidence}
                    maxWidth={resultsWorkspaceMediaWidth}
                    style={styles.workspaceHero}
                  />
                  <View style={styles.workspaceDetail}>
                    {detectedItemsSection}
                    {styleMatchSection}
                  </View>
                </View>
              ) : (
                <>
                  {/* Hero */}
                  <ScanResultHero
                    imageUri={scanImageUri}
                    category={v2Data.category}
                    confidence={v2Data.confidence}
                  />
                  {detectedItemsSection}
                </>
              )}

              {/* Build 32: one commerce card per detected item, shown
                  simultaneously — independent of the single-selection
                  "Find Matches" flow above. */}
              {isConfirmationStep && !analysis?.selectedItemResult ? (
                <MultiItemCommerceSection
                  candidates={confirmationCandidates}
                  cardsByCandidateId={multiItemCommerceByCandidateId}
                  status={multiItemCommerceStatus}
                  deferred={Boolean(analysis?.commerceDeferred)}
                  // useKScan holds commerce for a multi-image detection result until
                  // the user selects a garment, so "dispatch is imminent" is false.
                  dispatchHeldForSelection={MULTI_IMAGE_SCANNER_ENABLED}
                  findMatchesAvailable={typeof onAnalyzeSelectedCandidate === 'function'}
                  onRetry={onRetryMultiItemCommerce}
                />
              ) : null}

              {/* VTO 2.1 Outfit Transfer: renders nothing unless its own gates
                  are open; reuses this result's detections and commerce. */}
              {isConfirmationStep && !analysis?.selectedItemResult ? (
                <VtoOutfitTransferEntry
                  candidates={confirmationCandidates}
                  cardsByCandidateId={multiItemCommerceByCandidateId}
                />
              ) : null}

              {/* Style Match Summary — single-column sheet only; the iPad
                  workspace renders it in its right pane above. */}
              {workspace ? null : styleMatchSection}

              {isConfirmationStep ? null : closetAction}

              {/* Add to Dressing Room — secondary action */}
              {onAddToDressingRoom ? (
                <TouchableOpacity
                  style={styles.secondaryCta}
                  onPress={onAddToDressingRoom}
                  activeOpacity={0.86}
                  accessibilityRole="button"
                  accessibilityLabel="Add this scan to a Dressing Room"
                >
                  <Text style={styles.secondaryCtaText}>Add Scan to Dressing Room</Text>
                </TouchableOpacity>
              ) : null}

              {/* Style Analysis */}
              <View style={styles.section}>
                <StyleAnalysisSection
                  analysisText={v2Data.styleAnalysis || v2Data.analysisText}
                  scanSourceId={scanSourceId ?? null}
                />
              </View>

              {/* Similar Finds: only show when there are at least 2 matches. */}
              {hasRenderableSimilarFinds ? (
                <View
                  style={styles.section}
                  onLayout={(event) => {
                    setSimilarFindsTarget({
                      key: similarFindsKey,
                      y: Math.max(event.nativeEvent.layout.y - SIMILAR_SCROLL_TOP_OFFSET, 0),
                    });
                  }}
                >
                  <SimilarFindsShelf
                    similarFinds={renderableSimilarFinds}
                    onViewAll={handleViewAllSimilar}
                    ownershipById={ownershipById}
                  />
                </View>
              ) : null}

              {/* Purchase Options — v127 (P1-B): pending/empty/error/retry
                  must be visible on the LIVE result surface, not only on the
                  unreachable AnalysisCard fallback. Options in hand always win. */}
              {detail && analysis?.scanReview ? <detail.ScanReviewPanel handle={analysis.scanReview} snapshot={analysis.identificationSnapshotV2} refinement={refinement} onRefinement={setRefinement} navigationHeld={navigationHeld} /> : null}
              {purchaseShelfMode === 'options' ? (
                <View style={styles.section}>
                  <PurchaseOptionsPanel
                    purchaseOptions={detail ? detail.optionsForScan(v2Data.purchaseOptions, analysis?.scanReview) : v2Data.purchaseOptions}
                    ownershipById={ownershipById}
                    navigationHeld={navigationHeld}
                  />
                </View>
              ) : purchaseShelfMode === 'pending' || purchaseShelfMode === 'error'
                || (purchaseShelfMode === 'empty' && !deferredSearchNotStarted) ? (
                <View style={styles.section}>
                  <PurchaseOptionsPanel
                    purchaseOptions={[]}
                    commerceStatus={purchaseShelfMode}
                    onRetry={onRetryCommerce}
                  />
                </View>
              ) : null}

              {/* Secondary organic discovery: rendered only with genuine eligible
                  products, after primary commerce, never in its place. */}
              {secondaryShelf ? (
                <View style={styles.section}>
                  <BlackOwnedDiscoveryShelf enabled response={secondaryShelf} />
                </View>
              ) : null}

              {/* Next-step framing above sticky actions.
                  Gated on there BEING sticky actions: every handler below is
                  conditional (a feature freeze, the confirmation step, no active
                  scan item, too few similar finds), and when they all resolve to
                  undefined the row renders null — leaving this question with
                  nothing to answer it. */}
              {hasStickyActions ? (
                <Text style={styles.nextStepPrompt}>
                  What would you like to do with this look?
                </Text>
              ) : null}

              {/* Closet tools footer (flag-guarded; renders null by default) */}
              <ScanResultUtilityFooter result={v2Data} />

              {/* Privacy footer */}
              <View style={styles.privacyFooter}>
                <Text style={styles.privacyText}>Private by design.</Text>
                <Text style={styles.privacySubtext}>
                  Your scan data stays under your control. Raw scans and uploaded images are not sold to third-party data buyers.
                </Text>
              </View>

              {/* Extra spacer so ScrollView content clears sticky action row */}
              <View style={{ height: SPACING.xl }} />
            </ScrollView>

            {/* Sticky Bottom Action Row */}
            <ScanResultActionRow
              onSave={isConfirmationStep ? undefined : onSaveToLibrary}
              saveLabel={saveActionLabel}
              saveOpensScreen={saveOpensScreen}
              navigationHeld={navigationHeld}
              onFindSimilar={
                isConfirmationStep
                  ? onAnalyzeSelectedCandidate
                    ? handleFindCandidateMatches
                    : undefined
                  : similarFindsTargetReady
                  ? handleFindSimilar
                  : undefined
              }
              findSimilarLabel={isConfirmationStep ? 'Find Matches' : 'Find Similar'}
              onAskStyleChat={isConfirmationStep ? undefined : onAskStyleChat}
              onAddToDressingRoom={isConfirmationStep ? undefined : onAddToDressingRoom}
              onLayout={(event) => setActionRowHeight(event.nativeEvent.layout.height)}
            />
          </View>
        </Animated.View>
      </View>
    </ResultSurfaceModal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.backdrop,
    justifyContent: 'flex-end',
    paddingHorizontal: SPACING.xl,
  },
  cardWrap: {
    borderRadius: card.borderRadius,
    overflow: 'visible',
    ...SHADOWS.editorialRaised,
  },
  glow: {
    ...StyleSheet.absoluteFillObject,
    top: SPACING.lg,
    bottom: SPACING.lg,
    left: SPACING.xl,
    right: SPACING.xl,
    borderRadius: card.borderRadius,
    backgroundColor: COLORS.goldMuted,
    opacity: 0.16,
  },
  card: {
    borderRadius: card.borderRadius,
    borderWidth: 1,
    borderColor: LUXURY.colors.border,
    overflow: 'hidden',
    backgroundColor: LUXURY.colors.pearl,
    // maxHeight set inline (responsive to live window height)
  },
  cardInner: {
    backgroundColor: LUXURY.colors.pearl,
    paddingHorizontal: card.paddingHorizontal,
    paddingVertical: card.paddingVertical,
  },
  header: {
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  brandTitle: {
    ...LUXURY.typography.brandMark,
    fontSize: 18,
    letterSpacing: 3.5,
    color: LUXURY.colors.plumDeep,
  },
  statusLabel: {
    ...LUXURY.typography.sectionLabel,
    fontSize: 10,
    letterSpacing: 2.8,
    color: LUXURY.colors.goldBrushed,
    marginTop: SPACING.xs,
  },
  backButton: {
    position: 'absolute',
    left: 0,
    top: 0,
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  backButtonText: {
    fontSize: 22,
    color: LUXURY.colors.plum,
  },
  divider: {
    alignItems: 'center',
    marginBottom: SPACING.lg,
  },
  dividerText: {
    fontSize: 14,
    color: LUXURY.colors.goldBrushed,
    letterSpacing: 4,
  },
  section: {
    marginTop: SPACING.lg,
  },
  // iPad results workspace (regular widths >= RESULTS_WORKSPACE_MIN_WINDOW_WIDTH).
  workspaceRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.xl,
  },
  workspaceHero: {
    alignSelf: 'flex-start',
    flexShrink: 0,
  },
  workspaceDetail: {
    flex: 1,
    minWidth: 0,
  },
  candidateEyebrow: {
    ...LUXURY.typography.sectionLabel,
    fontSize: 10,
    letterSpacing: 2.2,
    color: LUXURY.colors.goldBrushed,
    marginBottom: SPACING.sm,
  },
  candidateList: {
    gap: SPACING.sm,
  },
  candidateButton: {
    minHeight: 54,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: LUXURY.colors.hairline,
    backgroundColor: LUXURY.colors.cream,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    justifyContent: 'center',
  },
  candidateButtonSelected: {
    borderColor: LUXURY.colors.gold,
    backgroundColor: LUXURY.colors.pearl,
  },
  candidateLabel: {
    ...LUXURY.typography.bodyStrong,
    fontSize: 13,
    color: LUXURY.colors.ink,
  },
  candidateLabelSelected: {
    color: LUXURY.colors.plumDeep,
  },
  candidateMeta: {
    ...LUXURY.typography.caption,
    fontSize: 10,
    letterSpacing: 0.6,
    color: LUXURY.colors.stone,
    marginTop: 2,
    textTransform: 'uppercase',
  },
  candidateMetaSelected: {
    color: LUXURY.colors.plum,
  },
  secondaryCta: {
    width: '100%',
    minHeight: 52,
    borderRadius: RADIUS.pill,
    borderWidth: 1.5,
    borderColor: LUXURY.colors.gold,
    backgroundColor: 'transparent',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: SPACING.lg,
  },
  secondaryCtaText: {
    ...LUXURY.typography.ctaSecondary,
    textAlign: 'center',
  },
  nextStepPrompt: {
    ...LUXURY.typography.caption,
    fontSize: 12,
    letterSpacing: 0.6,
    color: LUXURY.colors.plum,
    textAlign: 'center',
    marginTop: SPACING.xl,
  },
  privacyFooter: {
    marginTop: SPACING.xl,
    paddingVertical: SPACING.md,
    alignItems: 'center',
  },
  privacyText: {
    ...LUXURY.typography.caption,
    fontSize: 11,
    letterSpacing: 1.2,
    color: LUXURY.colors.stone,
  },
  reviewCtaWrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgb(255, 253, 249)',
    borderTopWidth: 1,
    borderTopColor: LUXURY.colors.border,
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.md,
    zIndex: 50,
    elevation: 50,
  },
  reviewCta: {
    minHeight: 52,
    borderRadius: RADIUS.pill,
    backgroundColor: LUXURY.colors.plum,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.lg,
  },
  reviewCtaDisabled: {
    opacity: 0.5,
  },
  reviewCtaText: {
    ...LUXURY.typography.cta,
    color: LUXURY.colors.inverse,
    textAlign: 'center',
  },
  privacySubtext: {
    ...LUXURY.typography.caption,
    fontSize: 10,
    letterSpacing: 0.8,
    color: LUXURY.colors.stone,
    textAlign: 'center',
    marginTop: SPACING.xs,
    opacity: 0.8,
  },
});
