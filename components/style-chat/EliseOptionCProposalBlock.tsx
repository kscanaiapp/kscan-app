import React, { useMemo, useRef, useState } from 'react';
import { View, Text, Image, StyleSheet } from 'react-native';
import * as ExpoCrypto from 'expo-crypto';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { InlineNotice } from '../luxury/InlineNotice';
import { LuxuryButton } from '../luxury/LuxuryButton';
import { supabase } from '../../services/supabaseClient';
import {
  createOptionCClient,
  failureCopy,
  OPTION_C_NOTICE,
  type OptionCDelivery,
  type OptionCOutcome,
  type OptionCPresented,
} from '../../services/style-chat/optionCConfirmation';

interface Props {
  delivery: OptionCDelivery;
  testID?: string;
  /** Injected in tests; defaults to the signed-in Supabase client. */
  client?: ReturnType<typeof createOptionCClient>;
}

function newOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return ExpoCrypto.randomUUID();
}

const STALE_CARD_GRACE_MS = 10 * 60_000;

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'review'; view: OptionCPresented }
  | { kind: 'saving'; view: OptionCPresented }
  | { kind: 'done'; outcome: OptionCOutcome }
  | { kind: 'error'; message: string };

/**
 * Option C confirmation card inside an Elise reply (Build 42, default OFF).
 *
 * Inline, never a second Modal (iOS refuses a Modal presented beside one that
 * is already showing). Shows ONLY the server's bound Watchlist write. "Saved"
 * appears only when the server returns OC-03 completion evidence. No purchase,
 * checkout or price alert is possible here.
 */
export function EliseOptionCProposalBlock({ delivery, testID = 'elise-option-c', client }: Props) {
  const api = useMemo(
    () => client ?? createOptionCClient((name, options) => supabase.functions.invoke(name, options), newOperationId),
    [client],
  );
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  // Synchronous guard: `busy` only takes effect on the next render, so a fast
  // double tap could send two decisions and let the losing 409 overwrite the
  // real outcome. One request at a time, one decision per card.
  const inFlight = useRef(false);
  const decided = useRef(false);

  if (delivery.status !== 'awaiting_confirmation') {
    const body = OPTION_C_NOTICE[delivery.status];
    return <InlineNotice variant="info" body={body} testID={`${testID}-${delivery.status}`} accessibilityLabel={body} />;
  }
  // A stored card from an earlier conversation: the proposal has lapsed, so no
  // review is offered (the server would refuse it anyway). Proposals live about
  // two minutes; the grace keeps a device clock that runs fast from hiding a
  // fresh card. The server stays the authority on expiry.
  if (phase.kind === 'idle' && Date.now() > delivery.expiresAt + STALE_CARD_GRACE_MS) {
    const body = 'This Watchlist request has expired. Nothing was saved. Ask Elise again if you still want it.';
    return <InlineNotice variant="info" body={body} testID={`${testID}-expired`} accessibilityLabel={body} />;
  }

  const review = async () => {
    if (inFlight.current || decided.current) return;
    inFlight.current = true;
    setPhase({ kind: 'loading' });
    try {
      const r = await api.present(delivery);
      setPhase(r.ok ? { kind: 'review', view: r.view } : { kind: 'error', message: failureCopy(r.code) });
    } finally {
      inFlight.current = false;
    }
  };
  const decide = async (approve: boolean, view: OptionCPresented) => {
    if (inFlight.current || decided.current) return;
    inFlight.current = true;
    decided.current = true;
    setPhase({ kind: 'saving', view });
    try {
      const outcome = approve
        ? await api.approve(delivery.conversationId, view)
        : await api.reject(delivery.conversationId, view);
      setPhase({ kind: 'done', outcome });
    } finally {
      inFlight.current = false;
    }
  };

  if (phase.kind === 'done') {
    const o = phase.outcome;
    const [variant, body] = o.kind === 'saved'
      ? ['success', o.alreadyWatched ? 'Already on your Watchlist.' : 'Saved to your Watchlist.']
      : o.kind === 'declined'
      ? ['info', 'Not saved. Nothing was changed.']
      : o.kind === 'pending'
      ? ['info', "Approved, but we couldn't confirm the save yet. Check your Watchlist before trying again."]
      : ['error', failureCopy(o.code)];
    return (
      <InlineNotice
        variant={variant as 'success' | 'info' | 'error'}
        body={body as string}
        testID={`${testID}-${o.kind}`}
        accessibilityLabel={body as string}
        accessibilityRole="alert"
      />
    );
  }
  if (phase.kind === 'error') {
    return <InlineNotice variant="error" body={phase.message} testID={`${testID}-error`} accessibilityLabel={phase.message} accessibilityRole="alert" />;
  }

  if (phase.kind === 'review' || phase.kind === 'saving') {
    const { view } = phase;
    const d = view.display;
    const price = d.price ? `${d.currency === 'USD' || !d.currency ? '$' : ''}${d.price}${d.currency && d.currency !== 'USD' ? ` ${d.currency}` : ''}` : null;
    const busy = phase.kind === 'saving';
    return (
      <View style={styles.card} testID={`${testID}-review`} accessibilityLabel="Confirm Watchlist save">
        <Text style={styles.eyebrow}>Confirm Watchlist save</Text>
        <View style={styles.row}>
          {d.imageUrl ? (
            <Image source={{ uri: d.imageUrl }} style={styles.image} accessibilityIgnoresInvertColors accessible={false} />
          ) : null}
          <View style={styles.body}>
            <Text style={styles.title} numberOfLines={3} testID={`${testID}-title`}>{d.title}</Text>
            <Text style={styles.meta} testID={`${testID}-merchant`}>
              {d.host ? `${d.merchant} · ${d.host}` : d.merchant}
            </Text>
            {price ? <Text style={styles.price} testID={`${testID}-price`}>Listed at {price}</Text> : null}
          </View>
        </View>
        <Text style={styles.effect} testID={`${testID}-effect`}>{d.effect}</Text>
        <Text style={styles.disclosure}>Nothing is bought. You can remove it from your Watchlist at any time.</Text>
        <View style={styles.actions}>
          <LuxuryButton
            title="Save to Watchlist"
            onPress={() => void decide(true, view)}
            loading={busy}
            disabled={busy}
            testID={`${testID}-approve`}
            accessibilityHint="Adds this item to your Watchlist"
          />
          <LuxuryButton
            title="Not now"
            variant="tertiary"
            onPress={() => void decide(false, view)}
            disabled={busy}
            testID={`${testID}-reject`}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card} testID={testID}>
      <Text style={styles.eyebrow}>Watchlist</Text>
      <Text style={styles.prompt}>
        {`Elise prepared a Watchlist save for result ${delivery.resultNumber}. Review it before anything is saved.`}
      </Text>
      <LuxuryButton
        title="Review"
        variant="secondary"
        onPress={() => void review()}
        loading={phase.kind === 'loading'}
        disabled={phase.kind === 'loading'}
        testID={`${testID}-review-open`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: SPACING.sm,
    padding: SPACING.md,
    gap: SPACING.sm,
    borderRadius: RADIUS.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.goldLight,
    backgroundColor: LUXURY.colors.warmWhite,
  },
  eyebrow: { color: LUXURY.colors.plum, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
  prompt: { color: LUXURY.colors.ink, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: 'row', gap: SPACING.sm },
  image: { width: 64, height: 64, borderRadius: RADIUS.sm, backgroundColor: LUXURY.colors.champagne },
  body: { flex: 1 },
  title: { color: LUXURY.colors.ink, fontSize: 14, fontWeight: '600' },
  meta: { color: LUXURY.colors.graphite, fontSize: 12, marginTop: 2 },
  price: { color: LUXURY.colors.graphite, fontSize: 12, marginTop: 2 },
  effect: { color: LUXURY.colors.ink, fontSize: 13 },
  disclosure: { color: LUXURY.colors.stone, fontSize: 11 },
  actions: { gap: SPACING.xs },
});
