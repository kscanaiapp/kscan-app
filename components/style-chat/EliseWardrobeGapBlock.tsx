// VTO 2.1 -- Wardrobe Gap inside Elise.
//
// Renders the app-owned `vto_wardrobe_gap` block: up to three looks built
// around the product the conversation is about, from the server's Complete the
// Look metadata. Every piece is labelled truthfully: the item being considered,
// a piece VERIFIED in this actor's Closet now, a missing or unresolved piece,
// and whether it is part of the try-on. Ownership comes only from the
// actor-scoped Closet resolver; a reference that does not resolve is never
// shown as owned and never swapped for something similar.
//
// Choosing a look generates nothing and touches no entitlement. "Try on this
// look" is the ONE shared Try It On control (consent, K+ and reservation live
// there), shown only for a look that can be visualized.

import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { currentActorScopeKey } from '../../services/actorScope';
import { isVto21EliseJourneyEnabled } from '../../services/vto/vtoResultStyling';
import {
  ELISE_WARDROBE_GAP_COPY,
  parseEliseWardrobeGapBlock,
  presentEliseWardrobeGapLook,
  wardrobeGapClosetServerIds,
  closetServerIdFromCandidate,
  wardrobeGapNeedsClosetGrowth,
  type EliseWardrobeGapPiece,
} from '../../services/vto/vtoEliseWardrobeGap';
import { resolveVtoClosetGarmentsByServerId, type VtoResolvedClosetGarment } from '../../services/vto/vtoClosetServerResolver';
import { buildVtoWardrobeGapCandidates, VTO_WARDROBE_GAP_COPY } from '../../services/vto/vtoWardrobeGap';
import {
  getVtoClosetAvailability,
  subscribeVtoClosetAvailability,
  vtoClosetAvailabilityEpochFor,
} from '../../services/vto/vtoClosetGrowth';
import { studioStartSelection } from '../../services/vto/vtoStudioSessionStore';
import { TryItOnEntry } from '../vto/TryItOnEntry';
import { VtoClosetGrowthPrompt } from '../vto/VtoClosetGrowthPrompt';
import type { StyleChatUiBlock } from '../../services/style-chat/types';

export interface EliseWardrobeGapBlockProps {
  block: StyleChatUiBlock;
  /** Puts the request back into an EMPTY composer. Never sends. */
  onAskAgain?: () => void;
  testID?: string;
}

type Resolution =
  | { status: 'loading' }
  | { status: 'ready'; actorKey: string; byServerId: Map<string, VtoResolvedClosetGarment> };

export function EliseWardrobeGapBlock({ block, onAskAgain, testID = 'elise-wardrobe-gap' }: EliseWardrobeGapBlockProps) {
  const { gates, experiences } = useVtoOutfitControls();
  const enabled = isVto21EliseJourneyEnabled('style_with_wardrobe', experiences);
  const parsed = useMemo(() => parseEliseWardrobeGapBlock(block), [block]);
  const actorKey = currentActorScopeKey();
  const serverIds = useMemo(() => (parsed ? wardrobeGapClosetServerIds(parsed.looks) : []), [parsed]);
  const [resolution, setResolution] = useState<Resolution>({ status: 'loading' });
  const [selectedLookId, setSelectedLookId] = useState<string | null>(null);
  // VTO 2.1 Closet growth: a committed add made from a growth action advances
  // this actor's epoch. The block then re-resolves the Closet pieces Elise
  // ALREADY named (read-only). It never rewrites Elise's looks: new pieces can
  // only join a look through a new Elise answer, which the customer asks for.
  const closetAvailability = useSyncExternalStore(
    subscribeVtoClosetAvailability,
    getVtoClosetAvailability,
    getVtoClosetAvailability,
  );
  const availabilityEpoch = vtoClosetAvailabilityEpochFor(closetAvailability, actorKey);
  const [baselineEpoch] = useState(availabilityEpoch);
  const closetGrewSinceLooks = availabilityEpoch > baselineEpoch;

  useEffect(() => {
    if (!enabled || !parsed) return undefined;
    let cancelled = false;
    // A refresh for the SAME actor keeps the current view (and the chosen look)
    // while it reads; anything else starts from loading.
    setResolution((prev) => (prev.status === 'ready' && prev.actorKey === actorKey ? prev : { status: 'loading' }));
    void resolveVtoClosetGarmentsByServerId(serverIds).then((byServerId) => {
      if (!cancelled) setResolution({ status: 'ready', actorKey, byServerId });
    });
    return () => { cancelled = true; };
    // Re-resolve when the actor changes: another account's Closet never applies.
  }, [enabled, parsed, serverIds, actorKey, availabilityEpoch]);

  const candidates = useMemo(() => {
    if (!parsed || resolution.status !== 'ready') return [];
    return buildVtoWardrobeGapCandidates({
      purchase: parsed.purchase,
      looks: parsed.looks,
      gates,
      resolveOwned: (candidateId) => {
        const serverId = closetServerIdFromCandidate(candidateId);
        return serverId ? resolution.byServerId.get(serverId)?.garment ?? null : null;
      },
    });
  }, [parsed, resolution, gates]);

  if (!enabled || !parsed) return null;
  if (resolution.status === 'loading' || resolution.actorKey !== actorKey) {
    return <View style={styles.card} testID={`${testID}-loading`}><Text style={styles.hint}>{ELISE_WARDROBE_GAP_COPY.title}</Text></View>;
  }

  const views = candidates.map(presentEliseWardrobeGapLook);
  const growth = wardrobeGapNeedsClosetGrowth(views);
  // An owned piece's id is `owned_<n>`: the n-th reference of that look. Its
  // title comes from the SAME resolved Closet row, never from model text.
  const ownedTitle = (lookId: string, pieceId: string): string => {
    const look = parsed.looks.find((entry) => entry.lookId === lookId);
    const match = /^owned_(\d+)$/.exec(pieceId);
    const ref = look && match ? look.ownedItems[Number(match[1])] : undefined;
    const serverId = ref ? closetServerIdFromCandidate(ref.candidateId) : null;
    return (serverId && resolution.byServerId.get(serverId)?.title) || ELISE_WARDROBE_GAP_COPY.kinds.verified_owned;
  };

  return (
    <View style={styles.card} testID={testID}>
      <Text style={styles.title} accessibilityRole="header">{ELISE_WARDROBE_GAP_COPY.title}</Text>
      <Text style={styles.anchor} numberOfLines={2}>{parsed.anchor.title}</Text>
      {candidates.map((candidate, index) => {
        const view = views[index];
        const selected = selectedLookId === candidate.lookId;
        const plan = candidate.composition.requestPlan;
        const launch = plan.kind === 'outfit' ? plan.top : plan.kind === 'single' ? plan.garment : null;
        const launchBottom = plan.kind === 'outfit' ? plan.bottom : null;
        return (
          <View key={candidate.lookId} style={[styles.look, selected && styles.lookSelected]} testID={`${testID}-look-${index}`}>
            <Text style={styles.occasion}>{VTO_WARDROBE_GAP_COPY.occasions[candidate.occasion]}</Text>
            {view.pieces.map((piece: EliseWardrobeGapPiece) => {
              const label = piece.kind === 'prospective_purchase'
                ? parsed.anchor.title
                : piece.kind === 'verified_owned'
                  ? ownedTitle(candidate.lookId, piece.pieceId)
                  : piece.kind === 'missing'
                    ? (piece.missingIsExhaustive ? ELISE_WARDROBE_GAP_COPY.missingExhaustive : ELISE_WARDROBE_GAP_COPY.missingScoped)
                    : ELISE_WARDROBE_GAP_COPY.kinds[piece.kind];
              return (
                <View key={piece.pieceId} style={styles.piece} testID={`${testID}-look-${index}-${piece.pieceId}`}>
                  <Text style={styles.kind}>{ELISE_WARDROBE_GAP_COPY.kinds[piece.kind]}</Text>
                  <Text style={styles.pieceLabel} numberOfLines={2}>{label}</Text>
                  <Text style={styles.vto}>{piece.vtoEligible ? ELISE_WARDROBE_GAP_COPY.vtoEligible : ELISE_WARDROBE_GAP_COPY.notVisualized}</Text>
                </View>
              );
            })}
            {view.unresolvedOwnedRefs > 0 ? (
              <Text style={styles.hint} testID={`${testID}-look-${index}-unresolved`}>{ELISE_WARDROBE_GAP_COPY.unresolved}</Text>
            ) : null}
            {!selected ? (
              <Pressable
                onPress={() => setSelectedLookId(candidate.lookId)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={({ pressed }) => [styles.select, pressed && styles.pressed]}
                testID={`${testID}-look-${index}-select`}
              >
                <Text style={styles.selectText}>{ELISE_WARDROBE_GAP_COPY.selectLook}</Text>
              </Pressable>
            ) : candidate.composition.visualizable && launch ? (
              <TryItOnEntry
                key={candidate.composition.selectionKey}
                garment={launch}
                garmentTitle={parsed.anchor.title}
                origin="elise"
                surface="product"
                initialOutfitBottom={launchBottom}
                onOpen={() => studioStartSelection(candidate.composition.selection)}
                testID={`${testID}-look-${index}-try-on`}
              />
            ) : (
              <Text style={styles.hint} testID={`${testID}-look-${index}-styling-only`}>{ELISE_WARDROBE_GAP_COPY.notVisualizable}</Text>
            )}
          </View>
        );
      })}
      <Text style={styles.disclaimer}>{ELISE_WARDROBE_GAP_COPY.disclaimer}</Text>
      {growth ? (
        <VtoClosetGrowthPrompt
          placement={growth === 'empty' ? 'wardrobe_gap_empty' : 'wardrobe_gap_partial'}
          lead={growth === 'empty' ? ELISE_WARDROBE_GAP_COPY.noOwnedMatch : null}
        />
      ) : null}
      {closetGrewSinceLooks ? (
        <Text style={styles.hint} testID={`${testID}-closet-updated`}>{ELISE_WARDROBE_GAP_COPY.closetUpdated}</Text>
      ) : null}
      {(growth || closetGrewSinceLooks) && onAskAgain ? (
        <Pressable
          onPress={onAskAgain}
          accessibilityRole="button"
          accessibilityHint={ELISE_WARDROBE_GAP_COPY.askAgainHint}
          style={({ pressed }) => [styles.askAgain, pressed && styles.pressed]}
          testID={`${testID}-ask-again`}
        >
          <Text style={styles.selectText}>{ELISE_WARDROBE_GAP_COPY.askAgain}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: SPACING.sm, padding: SPACING.md, gap: SPACING.sm, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline, backgroundColor: LUXURY.colors.ivory },
  title: { ...LUXURY.typography.body, fontSize: 16, color: LUXURY.colors.ink, letterSpacing: 0.5 },
  anchor: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.graphite },
  look: { paddingVertical: SPACING.sm, borderTopWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline, gap: SPACING.xs },
  lookSelected: { borderTopColor: LUXURY.colors.plum },
  occasion: { ...LUXURY.typography.body, fontSize: 11, letterSpacing: 1.2, color: LUXURY.colors.stone, textTransform: 'uppercase' },
  piece: { paddingVertical: 2 },
  kind: { ...LUXURY.typography.body, fontSize: 10, letterSpacing: 1, color: LUXURY.colors.stone, textTransform: 'uppercase' },
  pieceLabel: { ...LUXURY.typography.body, fontSize: 14, color: LUXURY.colors.ink },
  vto: { ...LUXURY.typography.body, fontSize: 11, color: LUXURY.colors.graphite },
  hint: { ...LUXURY.typography.body, fontSize: 12, color: LUXURY.colors.graphite },
  select: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: SPACING.md, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.plum },
  askAgain: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: SPACING.md },
  selectText: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.plum },
  pressed: { opacity: 0.7 },
  disclaimer: { ...LUXURY.typography.body, fontSize: 11, color: LUXURY.colors.stone },
});
