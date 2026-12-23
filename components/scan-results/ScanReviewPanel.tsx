import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { LUXURY, SPACING } from '../../constants/theme';
import { currentActorScopeKey } from '../../services/actorScope';
import { prepareScanConversation } from '../../services/style-chat/styleChatHandoffContext';
import { supabase } from '../../services/supabaseClient';
import { normalizeCommerceHydrationResponse } from '../../services/commerceHydration';
import {
  type Change,
  currentScan,
  listingNotes,
  matchEvidence,
  refinementBody,
  scanStylingDraft,
} from '../../services/scanContextReview';
import { mapRawProductToPurchaseOption, type PurchaseOption } from './types';
import { PurchaseOptionsPanel } from './PurchaseOptionsPanel';

export function optionsForScan(options: PurchaseOption[] | undefined, handle: object | undefined) {
  const context = currentScan(handle, currentActorScopeKey());
  return context ? annotateOptions(options, context.matches, context.notes) : options;
}

function annotateOptions(
  options: PurchaseOption[] | undefined,
  matches: Map<string, string>,
  notes: Map<string, string>,
) {
  if (!matches?.size) return options;
  return options?.map((option) => {
    const inspirationLabel = matches.get(option.id);
    if (!inspirationLabel) return option;
    const label = inspirationLabel === 'Verified exact product' && option.matchMetadata?.tier !== 'exact'
      ? 'Match not established'
      : inspirationLabel;
    return {
      ...option,
      inspirationLabel: label,
      matchNote: notes.get(option.id),
      ...(option.vtoGarment ? { vtoGarment: { ...option.vtoGarment, scanMatch: label } } : {}),
    };
  });
}

/** Alternatives the customer asked for on one scan, and what to tell them about it. */
export type ScanRefinement = { handle: object; notice: string; options?: PurchaseOption[] };

/**
 * `refinement` / `onRefinement` let the result hold the alternatives, because this
 * panel unmounts whenever the result steps aside for another screen.
 */
export function ScanReviewPanel(
  { handle, snapshot, refinement, onRefinement, navigationHeld = false }: {
    handle: object;
    snapshot?: { identification?: unknown; source?: string } | null;
    refinement?: ScanRefinement;
    onRefinement?: (next: ScanRefinement | undefined) => void;
    /** Opening Elise waits (see useNavigationHeldByTryOn); the action row says why. */
    navigationHeld?: boolean;
  },
) {
  const review = currentScan(handle, currentActorScopeKey());
  const pending = useRef<AbortController | null>(null);
  const [local, setLocal] = useState<ScanRefinement>();
  const result = onRefinement ? refinement : local;
  const setResult = onRefinement ?? setLocal;
  useEffect(() => () => {
    if (!pending.current) return;
    pending.current.abort();
    pending.current = null;
    setResult(undefined);
  }, [handle]);
  if (!review) return null;
  const visible = result?.handle === handle ? result : null;
  const style = () => {
    if (currentScan(handle, currentActorScopeKey()) !== review) return;
    if (
      prepareScanConversation({
        actor: review.actor,
        text: scanStylingDraft(review),
        context: {
          source: snapshot?.source === 'camera' ? 'camera' : 'upload',
          category: review.category,
          identificationV2: snapshot?.identification,
          descriptors: review.details.slice(0, 4),
        },
      })
    ) router.push('/style-chat');
  };
  async function refine(action: Change) {
    if (!review || pending.current || currentActorScopeKey() !== review.actor) return;
    const body = refinementBody(review, currentActorScopeKey(), action, Date.now());
    if (!body) {
      setResult({ handle, notice: 'This search has expired. Start a new scan to refine it.' });
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    setResult({ handle, notice: 'Checking alternatives…' });
    const live = () => pending.current === controller && currentActorScopeKey() === review.actor;
    try {
      const {data:{session}} = await supabase.auth.getSession();
      if(!live() || controller.signal.aborted || !session?.access_token || !session.user?.id ||
        !review.actor.startsWith(session.user.id+'#'))throw Error();
      const { data, error } = await supabase.functions.invoke('scan-identify', {
        body,
        headers:{Authorization:'Bearer '+session.access_token},
        signal: controller.signal,
      });
      if (!live()) return;
      const block = data?.scannerRefinement;
      if (
        error || controller.signal.aborted ||
        block?.contractVersion !== 'scanner_contextual_intelligence_v2' ||
        block.status !== 'applied' || block.visualRecognitionRepeated !== false ||
        block.reusedScanContext !== true
      ) throw Error();
      const shelf = normalizeCommerceHydrationResponse(data);
      if (data.status !== 'completed' || (!shelf.purchaseOptions.length && shelf.errorType !== 'no_results')) throw Error();
      const products = shelf.purchaseOptions.slice(0, 10);
      const options = annotateOptions(
        products.map(mapRawProductToPurchaseOption),
        matchEvidence(block),
        listingNotes(block),
      );
      setResult({
        handle,
        options,
        notice: options?.length
          ? 'Alternatives for this scan'
          : 'No options matched. Your original results are below.',
      });
    } catch {
      if (live()) {
        setResult({
          handle,
          notice: 'Could not refine this search. Keep the original results or scan again.',
        });
      }
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }
  return (
    <View style={styles.box}>
      <Text style={styles.title}>Scan details</Text>
      {review.details.slice(0, 4).map((d, i) => <Text key={i} style={styles.body}>{d}</Text>)}
      {!!review.roles.length && <Text style={styles.body}>In this look · {review.roles.join(', ')}</Text>}
      {review.same > 0 && <Text style={styles.body}>Repeated listing groups · {review.same}</Text>}
      <Pressable
        accessibilityRole='button'
        accessibilityState={{ disabled: navigationHeld }}
        disabled={navigationHeld}
        style={[styles.tap, navigationHeld && styles.held]}
        onPress={style}
      >
        <Text style={styles.title}>Style this with Elise</Text>
      </Pressable>
      {review.changes.map((change) => (
        <Pressable
          accessibilityRole='button'
          key={change}
          style={styles.tap}
          disabled={!!pending.current}
          onPress={() => void refine(change)}
        >
          <Text style={styles.title}>
            {change === 'pre_owned' ? 'Find pre-owned options' : 'Find a similar silhouette'}
          </Text>
        </Pressable>
      ))}
      {!!visible && <Text accessibilityLiveRegion='polite' style={styles.body}>{visible.notice}</Text>}
      {!!visible?.options?.length && <PurchaseOptionsPanel purchaseOptions={visible.options} navigationHeld={navigationHeld} />}
    </View>
  );
}
const styles = StyleSheet.create({
  box: { padding: SPACING.md, gap: SPACING.xs },
  body: { ...LUXURY.typography.body, fontSize: 14, color: LUXURY.colors.graphite },
  title: { ...LUXURY.typography.body, fontSize: 16, color: LUXURY.colors.plum },
  tap: { minHeight: 48, justifyContent: 'center' },
  held: { opacity: 0.6 },
});
