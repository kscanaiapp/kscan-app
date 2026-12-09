// VTO Evolution 2.1 -- "Recreate this look" (Outfit Transfer), an inline panel
// on the Scanner result. It opens no modal of its own: it lives inside the
// result surface, and its try-on goes through the standard TryItOnEntry (the
// one shared launch host, eligibility and K+ path).
//
// Input is what the Scanner ALREADY produced for this result: the validated
// detection candidates and their verified commerce cards. No second Scanner
// request, no inspiration pixels: the sheet never receives the photo.
//
// The customer picks, per piece, one of their own Closet items or a shown
// product. Every piece says what it honestly is (Scanner products are SIMILAR
// items, never "exact"; Closet items are owned ALTERNATIVES). Tapping "Try on
// this look" opens the existing try-on sheet (through TryItOnEntry) with that
// selection; generation still needs the customer's own photo, consent, K+ and
// an explicit tap there.

import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { useVtoOwnedLookOptions, type VtoOwnedLookOption } from '../../hooks/useVtoLookSources';
import type { ItemCommerceCard } from '../../services/multiItemCommerce';
import type { OutfitConfirmationCandidate } from '../../services/outfitConfirmation/outfitDetectionBridge';
import { selectCommerceDestination } from '../../services/commerceDestination';
import { openExternalUrl } from '../../services/openExternalUrl';
import {
  chooseInspirationPieceOption,
  inspirationPiecesFromDetections,
  rankInspirationPieceOptions,
  VTO_INSPIRATION_COPY as COPY,
  type VtoPieceOption,
  type VtoVerifiedCommerceCandidate,
} from '../../services/vto/vtoInspiration';
import { composeVtoLook, VTO_LOOK_COPY, type VtoLookPieceInput } from '../../services/vto/vtoLookComposition';
import { vtoGarmentIdentity } from '../../services/vto/vtoOutfitSelection';
import { studioStartSelection } from '../../services/vto/vtoStudioSessionStore';
import type { VtoGarmentInput } from '../../types/vto';
import { InlineNotice } from '../luxury';
import { mapRawProductToPurchaseOption } from '../scan-results/types';
import { TryItOnEntry } from './TryItOnEntry';

export interface VtoOutfitTransferPanelProps {
  onClose: () => void;
  candidates: readonly OutfitConfirmationCandidate[];
  cardsByCandidateId: ReadonlyMap<string, ItemCommerceCard>;
  testID?: string;
}

interface CommerceEntry { candidate: VtoVerifiedCommerceCandidate; title: string; destination: string | null; thumbnail: string | null }

/** Verified commerce for one detected item, via the result shelf's own mapper. */
export function commerceEntriesForCard(card: ItemCommerceCard | undefined): CommerceEntry[] {
  if (!card) return [];
  const raw = [card.bestMatch, ...(card.alternatives ?? [])].filter(Boolean) as unknown[];
  return raw
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
    .map((p, index) => mapRawProductToPurchaseOption(p, index))
    .filter((option) => Boolean(option.vtoGarment))
    .map((option) => ({
      // A Scanner match is not proof the product IS the observed garment.
      candidate: { garment: option.vtoGarment as VtoGarmentInput, match: 'similar' as const },
      title: option.title ?? option.retailer ?? 'Item',
      // The result shelf's own merchant-destination rule; never rewritten.
      destination: selectCommerceDestination([option.productUrl]),
      thumbnail: option.vtoGarment?.imageUrl ?? null,
    }));
}

export function VtoOutfitTransferPanel({ onClose, candidates, cardsByCandidateId, testID = 'vto-recreate-look' }: VtoOutfitTransferPanelProps) {
  const { gates } = useVtoOutfitControls();
  const owned = useVtoOwnedLookOptions(true, gates);
  const [pieces, setPieces] = useState<VtoLookPieceInput[]>(() => inspirationPiecesFromDetections(
    candidates.map((c) => ({ candidateId: c.id, category: c.category, subtype: c.subtype, bounds: c.bounds })),
  ));
  const [resolvedOwned, setResolvedOwned] = useState<Map<string, VtoGarmentInput>>(new Map());
  const [busyPiece, setBusyPiece] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const commerceByPiece = useMemo(() => {
    const map = new Map<string, CommerceEntry[]>();
    for (const c of candidates) map.set(c.id, commerceEntriesForCard(cardsByCandidateId.get(c.id)));
    return map;
  }, [candidates, cardsByCandidateId]);

  // Owned garments as offered: the resolved (server-identity) garment once the
  // customer has picked it, the provisional one before. Lookups by identity
  // cover both, keyed back to the Closet option.
  const ownedGarments = useCallback((resolved: ReadonlyMap<string, VtoGarmentInput>) => (
    owned.options.map((o) => resolved.get(o.closetItemId) ?? o.garment)
  ), [owned.options]);
  const ownedById = useMemo(() => {
    const map = new Map<string, VtoOwnedLookOption>();
    for (const o of owned.options) {
      map.set(vtoGarmentIdentity(o.garment), o);
      const r = resolvedOwned.get(o.closetItemId);
      if (r) map.set(vtoGarmentIdentity(r), o);
    }
    return map;
  }, [owned.options, resolvedOwned]);
  const commerceMeta = useMemo(() => {
    const map = new Map<string, CommerceEntry>();
    for (const list of commerceByPiece.values()) for (const e of list) map.set(vtoGarmentIdentity(e.candidate.garment), e);
    return map;
  }, [commerceByPiece]);

  const offeredWith = useCallback((piece: VtoLookPieceInput, resolved: ReadonlyMap<string, VtoGarmentInput>): VtoPieceOption[] => (
    rankInspirationPieceOptions(piece, {
      owned: ownedGarments(resolved),
      commerce: (commerceByPiece.get(piece.pieceId) ?? []).map((e) => e.candidate),
    })
  ), [ownedGarments, commerceByPiece]);
  const offeredFor = useCallback((piece: VtoLookPieceInput) => offeredWith(piece, resolvedOwned), [offeredWith, resolvedOwned]);

  const composition = useMemo(() => composeVtoLook(pieces, gates), [pieces, gates]);

  const choose = useCallback(async (piece: VtoLookPieceInput, option: VtoPieceOption | null) => {
    setNotice(null);
    let chosen = option;
    let offered = offeredFor(piece);
    if (option && option.origin === 'owned') {
      const entry: VtoOwnedLookOption | undefined = ownedById.get(vtoGarmentIdentity(option.garment));
      if (!entry) return;
      setBusyPiece(piece.pieceId);
      const resolved = await owned.resolve(entry);
      setBusyPiece(null);
      if (!resolved.ok) {
        setNotice('That Closet piece cannot be used for a try-on right now.');
        return;
      }
      const nextResolved = new Map(resolvedOwned).set(entry.closetItemId, resolved.garment);
      setResolvedOwned(nextResolved);
      offered = offeredWith(piece, nextResolved);
      chosen = offered.find((o) => vtoGarmentIdentity(o.garment) === vtoGarmentIdentity(resolved.garment)) ?? null;
      if (!chosen) return;
    }
    setPieces((prev) => {
      const out = chooseInspirationPieceOption(prev, piece.pieceId, chosen, offered);
      return out.ok ? out.pieces : prev;
    });
  }, [offeredFor, offeredWith, owned, ownedById, resolvedOwned]);

  const plan = composition.requestPlan;
  const launch = plan.kind === 'outfit' ? plan.top : plan.kind === 'single' ? plan.garment : null;
  const launchBottom = plan.kind === 'outfit' ? plan.bottom : null;
  const launchMeta = launch ? commerceMeta.get(vtoGarmentIdentity(launch)) : undefined;

  // The Studio's original is the look as composed here, recorded when the
  // customer actually opens the try-on (not on every piece tap).
  const recordOriginal = useCallback(() => {
    if (composition.visualizable) studioStartSelection(composition.selection);
  }, [composition]);

  return (
    <View style={styles.panel} testID={testID}>
      <View style={styles.header}>
        <Text style={styles.title} accessibilityRole="header">{COPY.title}</Text>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Hide Recreate this look" testID={`${testID}-close`} hitSlop={12}>
          <Text style={styles.close}>Hide</Text>
        </Pressable>
      </View>
      <View style={styles.body}>
        <Text style={styles.intro}>{COPY.intro}</Text>
        <Text style={styles.privacy} testID={`${testID}-privacy`}>{COPY.privacy}</Text>
        {owned.loading ? <ActivityIndicator accessibilityLabel="Loading your Closet" testID={`${testID}-loading`} /> : null}
        {owned.failed ? <InlineNotice variant="info" body="Your Closet could not be loaded. You can still choose items to shop." testID={`${testID}-closet-failed`} /> : null}
        {notice ? <InlineNotice variant="info" body={notice} testID={`${testID}-notice`} /> : null}

        {pieces.map((piece) => {
          const outcome = composition.pieces.find((p) => p.pieceId === piece.pieceId);
          const offered = offeredFor(piece);
          const chosenId = piece.garment ? vtoGarmentIdentity(piece.garment) : null;
          return (
            <View key={piece.pieceId} style={styles.piece} testID={`${testID}-piece-${piece.pieceId}`}>
              <Text style={styles.pieceLabel}>{piece.label}</Text>
              <Text style={styles.status} testID={`${testID}-status-${piece.pieceId}`}>
                {outcome ? VTO_LOOK_COPY.statuses[outcome.status] : ''}
              </Text>
              {outcome?.status === 'unsupported' ? <Text style={styles.hint}>{COPY.advisory}</Text> : null}
              {offered.length === 0 && outcome?.status !== 'unsupported' ? <Text style={styles.hint}>{COPY.noOptions}</Text> : null}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
                {offered.map((option) => {
                  const id = vtoGarmentIdentity(option.garment);
                  const selected = id === chosenId;
                  const title = option.origin === 'owned'
                    ? ownedById.get(id)?.title ?? 'Closet piece'
                    : commerceMeta.get(id)?.title ?? 'Item';
                  const thumb = option.origin === 'owned' ? ownedById.get(id)?.thumbnailUri ?? null : commerceMeta.get(id)?.thumbnail ?? null;
                  const group = option.origin === 'owned' ? COPY.ownedGroup : COPY.commerceGroup;
                  return (
                    <Pressable
                      key={id}
                      onPress={() => void choose(piece, selected ? null : option)}
                      disabled={busyPiece !== null}
                      style={[styles.option, selected && styles.optionSelected]}
                      accessibilityRole="button"
                      accessibilityState={{ selected, disabled: busyPiece !== null }}
                      accessibilityLabel={`${group}: ${title}`}
                      testID={`${testID}-option-${piece.pieceId}-${id}`}
                    >
                      {thumb ? <Image source={{ uri: thumb }} style={styles.thumb} accessibilityIgnoresInvertColors /> : <View style={styles.thumb} />}
                      <Text style={styles.optionGroup}>{group}</Text>
                      <Text style={styles.optionTitle} numberOfLines={2}>{title}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              {busyPiece === piece.pieceId ? <ActivityIndicator accessibilityLabel="Preparing your Closet piece" /> : null}
            </View>
          );
        })}

        <View style={styles.summary} testID={`${testID}-summary`}>
          <Text style={styles.summaryLabel} testID={`${testID}-label`}>{VTO_LOOK_COPY.labels[composition.label]}</Text>
          {composition.label === 'reconstructed' ? <Text style={styles.hint}>{VTO_LOOK_COPY.reconstructedNotice}</Text> : null}
          {plan.kind === 'needs_top' ? <Text style={styles.hint}>{VTO_LOOK_COPY.needsTop}</Text> : null}
          {!composition.visualizable && plan.kind !== 'needs_top' ? (
            <Text style={styles.hint} testID={`${testID}-choose-hint`}>Choose a piece above to try this look on.</Text>
          ) : null}
        </View>
        {/* The standard Try It On control: it decides eligibility and the K+
            path, and opens the one shared try-on sheet. Nothing generates
            until the customer starts it there. */}
        {composition.visualizable && launch ? (
          <TryItOnEntry
            key={`${vtoGarmentIdentity(launch)}|${launchBottom ? vtoGarmentIdentity(launchBottom) : ''}`}
            garment={launch}
            garmentTitle={launchMeta?.title ?? 'this look'}
            origin="scan_result"
            surface="scan_result"
            initialOutfitBottom={launchBottom}
            onOpen={recordOriginal}
            onShop={launchMeta?.destination ? () => void openExternalUrl(launchMeta.destination as string) : undefined}
            testID={`${testID}-try-on`}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginTop: SPACING.md, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline, backgroundColor: LUXURY.colors.ivory },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: SPACING.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline },
  title: { ...LUXURY.typography.body, fontSize: 18, color: LUXURY.colors.ink, letterSpacing: 0.6 },
  close: { ...LUXURY.typography.body, fontSize: 14, color: LUXURY.colors.plum },
  body: { padding: SPACING.lg, gap: SPACING.md },
  intro: { ...LUXURY.typography.body, fontSize: 14, color: LUXURY.colors.graphite },
  privacy: { ...LUXURY.typography.body, fontSize: 12, color: LUXURY.colors.stone },
  piece: { paddingVertical: SPACING.md, borderTopWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline, gap: SPACING.xs },
  pieceLabel: { ...LUXURY.typography.body, fontSize: 15, color: LUXURY.colors.ink, textTransform: 'capitalize' },
  status: { ...LUXURY.typography.body, fontSize: 11, letterSpacing: 1.2, color: LUXURY.colors.stone, textTransform: 'uppercase' },
  hint: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.graphite },
  options: { gap: SPACING.sm, paddingVertical: SPACING.xs },
  option: { width: 108, padding: SPACING.xs, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.border, backgroundColor: LUXURY.colors.warmWhite },
  optionSelected: { borderColor: LUXURY.colors.plum, borderWidth: 1.5 },
  thumb: { width: '100%', height: 112, borderRadius: RADIUS.sm, backgroundColor: LUXURY.colors.champagne },
  optionGroup: { ...LUXURY.typography.body, fontSize: 10, letterSpacing: 1, color: LUXURY.colors.stone, marginTop: SPACING.xs },
  optionTitle: { ...LUXURY.typography.body, fontSize: 12, color: LUXURY.colors.ink },
  summary: { paddingVertical: SPACING.md, gap: SPACING.xs },
  summaryLabel: { ...LUXURY.typography.body, fontSize: 15, color: LUXURY.colors.ink },
});
