// VTO 2.1 -- Intelligent Replacement through Elise.
//
// Renders the app-owned `vto_replacement_intent` block: ONE change Elise
// suggested for the customer's active Try-On Studio look, already validated by
// the server and again by the client. The EXISTING replacement engine plans
// it, builds the before/after proposal and records the decision:
//
//   plan    -> which slot, a restore, or "does not apply" (with the reason)
//   propose -> original piece, the replacement, what stays, what is removed,
//              the resulting look and whether it can be tried on
//   decide  -> only an explicit tap; accepting a proposal made against a look
//              that has since changed is STALE and applies nothing
//
// Accepting changes the Studio's active selection only. It generates nothing,
// saves nothing, buys nothing and touches no entitlement; "Back to original"
// restores the selection the Studio started from.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { useVtoOwnedLookOptions, type VtoOwnedLookOption } from '../../hooks/useVtoLookSources';
import { currentActorScopeKey } from '../../services/actorScope';
import { isVto21EliseJourneyEnabled } from '../../services/vto/vtoResultStyling';
import {
  ELISE_REPLACEMENT_COPY,
  parseEliseVtoReplacementBlock,
  resolveEliseReplacementSession,
} from '../../services/vto/vtoEliseReplacement';
import {
  decideVtoReplacement,
  planVtoReplacement,
  proposeVtoReplacement,
  VTO_REPLACEMENT_COPY,
  type VtoReplacementProposal,
} from '../../services/vto/vtoReplacement';
import { TryItOnEntry } from '../vto/TryItOnEntry';
import { resolveVtoOutfitRequestPlan, vtoOutfitSelectionKey, deriveVtoOutfitSlot, vtoGarmentIdentity, type VtoOutfitSelection } from '../../services/vto/vtoOutfitSelection';
import {
  getVtoStudioSession,
  studioRevertToOriginal,
  studioSetActiveSelection,
  subscribeVtoStudioSession,
} from '../../services/vto/vtoStudioSessionStore';
import type { VtoGarmentSlot } from '../../types/vto';
import type { StyleChatUiBlock } from '../../services/style-chat/types';
import { VtoClosetGrowthPrompt } from '../vto/VtoClosetGrowthPrompt';

export interface EliseReplacementProposalBlockProps {
  block: StyleChatUiBlock;
  testID?: string;
}

const SLOT_LABEL: Record<VtoGarmentSlot, string> = { top: 'Top', bottom: 'Bottom', full_body: 'Full outfit piece' };

function slotsOf(selection: VtoOutfitSelection): VtoGarmentSlot[] {
  return selection.fullBody ? ['full_body'] : [
    ...(selection.top ? ['top' as const] : []),
    ...(selection.bottom ? ['bottom' as const] : []),
  ];
}

function useStudioSession() {
  const [session, setSession] = useState(() => getVtoStudioSession());
  useEffect(() => subscribeVtoStudioSession(() => setSession(getVtoStudioSession())), []);
  return session;
}

type Outcome = null | 'accepted' | 'rejected' | 'stale' | 'restored';

export function EliseReplacementProposalBlock({ block, testID = 'elise-replacement' }: EliseReplacementProposalBlockProps) {
  const { gates, experiences, integrated } = useVtoOutfitControls();
  const enabled = isVto21EliseJourneyEnabled('replacement', experiences);
  const parsed = useMemo(() => parseEliseVtoReplacementBlock(block), [block]);
  const session = useStudioSession();
  const availability = parsed ? resolveEliseReplacementSession(parsed, session, currentActorScopeKey()) : null;
  const live = availability?.ok ? availability.session : null;
  const plan = parsed && live ? planVtoReplacement(parsed.intent, { active: live.active, original: live.original }) : null;

  const [chosenSlot, setChosenSlot] = useState<VtoGarmentSlot | null>(null);
  const [proposal, setProposal] = useState<VtoReplacementProposal | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const slot: VtoGarmentSlot | null = plan?.action === 'choose_option' ? plan.slot : chosenSlot;
  const wantsOptions = Boolean(enabled && live && slot && !outcome);
  const owned = useVtoOwnedLookOptions(wantsOptions, gates);
  const options = useMemo(
    () => owned.options.filter((option) => slot !== null && deriveVtoOutfitSlot(option.garment, gates) === slot),
    [owned.options, slot, gates],
  );
  const titleByIdentity = useMemo(() => {
    const map = new Map<string, string>();
    for (const option of owned.options) map.set(vtoGarmentIdentity(option.garment), option.title);
    return map;
  }, [owned.options]);

  const pick = useCallback(async (option: VtoOwnedLookOption) => {
    if (!live || !slot) return;
    setNotice(null);
    setBusy(true);
    const resolved = await owned.resolve(option);
    setBusy(false);
    const after = getVtoStudioSession();
    if (!parsed || !resolveEliseReplacementSession(parsed, after, currentActorScopeKey()).ok ||
        vtoOutfitSelectionKey(after.active) !== vtoOutfitSelectionKey(live.active)) {
      setOutcome('stale');
      return;
    }
    if (!resolved.ok) {
      setNotice('That Closet piece cannot be used for a try-on right now.');
      return;
    }
    titleByIdentity.set(vtoGarmentIdentity(resolved.garment), option.title);
    // Proposed against the look as it is NOW; a later change makes it stale.
    const current = getVtoStudioSession().active;
    setProposal(proposeVtoReplacement(current, slot, { garment: resolved.garment, origin: 'owned', identity: 'alternative', reasons: ['same_slot'] }, gates));
  }, [parsed, live, slot, owned, gates, titleByIdentity]);

  const decide = useCallback((decision: 'accept' | 'reject') => {
    if (!proposal || !parsed || !resolveEliseReplacementSession(parsed, getVtoStudioSession(), currentActorScopeKey()).ok) return;
    const result = decideVtoReplacement(proposal, getVtoStudioSession().active, decision);
    setProposal(result.proposal);
    if (result.apply) {
      studioSetActiveSelection(result.apply);
      setOutcome('accepted');
    } else {
      setOutcome(result.proposal.decision === 'stale' ? 'stale' : result.proposal.decision === 'rejected' ? 'rejected' : null);
    }
  }, [proposal, parsed]);

  // Only a live result for the proposal's exact base can start a reviewed replacement.
  const previous = live?.looks.find(look => look.selectionKey === proposal?.baseSelectionKey && look.dataUri && look.requestId);
  const changed = useMemo(() => {
    if (!integrated || !previous || proposal?.decision !== 'accepted' || !proposal.proposedSelection) return null;
    const request = resolveVtoOutfitRequestPlan(proposal.proposedSelection, gates);
    if (request.kind !== 'single' && request.kind !== 'outfit') return null;
    const garment = request.kind === 'single' ? request.garment : request.top;
    const bottom = request.kind === 'outfit' ? request.bottom : null;
    if (garment.source?.type === 'user_supplied_garment' || bottom?.source?.type === 'user_supplied_garment') return null;
    const reviewContext = ['replace', proposal.targetSlot, previous.id].join('/');
    return { primary: { ...garment, reviewContext }, bottom, key: vtoOutfitSelectionKey(proposal.proposedSelection) };
  }, [integrated, previous, proposal, gates]);

  if (!enabled || !parsed) return null;

  const name = (identity: string | null, fallback: string) => (identity && titleByIdentity.get(identity)) || fallback;
  const header = (
    <>
      <Text style={styles.title} accessibilityRole="header">{ELISE_REPLACEMENT_COPY.title}</Text>
      <Text style={styles.kind}>{VTO_REPLACEMENT_COPY.intents[parsed.intent.kind]}</Text>
    </>
  );

  if (!live) {
    return (
      <View style={styles.card} testID={testID}>
        {header}
        <Text style={styles.hint} testID={`${testID}-unavailable`}>
          {availability && 'reason' in availability && availability.reason === 'other_session' ? ELISE_REPLACEMENT_COPY.otherSession : ELISE_REPLACEMENT_COPY.noStudio}
        </Text>
      </View>
    );
  }

  if (outcome) {
    const copy = outcome === 'accepted' ? ELISE_REPLACEMENT_COPY.accepted
      : outcome === 'restored' ? ELISE_REPLACEMENT_COPY.restoreAccepted
        : outcome === 'stale' ? VTO_REPLACEMENT_COPY.stale
          : ELISE_REPLACEMENT_COPY.rejected;
    return (
      <View style={styles.card} testID={testID}>
        {header}
        <Text style={styles.body} testID={`${testID}-outcome-${outcome}`}>{copy}</Text>
        {outcome === 'accepted' && changed && changed.key === vtoOutfitSelectionKey(live.active) && (
          <TryItOnEntry garment={changed.primary} initialOutfitBottom={changed.bottom}
            origin={changed.primary.source?.type === 'closet_item' ? 'closet_item' : 'elise'}
            garmentTitle="Updated look" surface="product" testID={testID + '-review'} />
        )}
      </View>
    );
  }

  if (plan?.action === 'not_applicable') {
    return (
      <View style={styles.card} testID={testID}>
        {header}
        <Text style={styles.hint} testID={`${testID}-not-applicable`}>
          {plan.reason === 'already_original' ? ELISE_REPLACEMENT_COPY.alreadyOriginal : ELISE_REPLACEMENT_COPY.notApplicable}
        </Text>
      </View>
    );
  }

  if (plan?.action === 'restore') {
    return (
      <View style={styles.card} testID={testID}>
        {header}
        <Text style={styles.body}>{ELISE_REPLACEMENT_COPY.intro}</Text>
        <View style={styles.row}>
          <Pressable
            onPress={() => { if (!resolveEliseReplacementSession(parsed, getVtoStudioSession(), currentActorScopeKey()).ok) return; studioRevertToOriginal(); setOutcome('restored'); }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
            testID={`${testID}-restore`}
          >
            <Text style={styles.primaryText}>{ELISE_REPLACEMENT_COPY.restoreOriginal}</Text>
          </Pressable>
          <Pressable onPress={() => setOutcome('rejected')} accessibilityRole="button" style={styles.secondary} testID={`${testID}-keep`}>
            <Text style={styles.secondaryText}>{VTO_REPLACEMENT_COPY.reject}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // choose_option, or reorder / refine (the customer names the slot first).
  const activeSlots = slotsOf(live.active);
  return (
    <View style={styles.card} testID={testID}>
      {header}
      <Text style={styles.body}>{ELISE_REPLACEMENT_COPY.intro}</Text>
      {plan?.action === 'refine' ? <Text style={styles.hint}>{ELISE_REPLACEMENT_COPY.refine}</Text> : null}
      {plan?.action !== 'choose_option' ? (
        <>
          <Text style={styles.hint}>{ELISE_REPLACEMENT_COPY.chooseSlot}</Text>
          <View style={styles.row}>
            {activeSlots.map((s) => (
              <Pressable
                key={s}
                onPress={() => { setChosenSlot(s); setProposal(null); }}
                accessibilityRole="button"
                accessibilityState={{ selected: chosenSlot === s }}
                style={[styles.secondary, chosenSlot === s && styles.selected]}
                testID={`${testID}-slot-${s}`}
              >
                <Text style={styles.secondaryText}>{SLOT_LABEL[s]}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : null}

      {slot && !proposal ? (
        owned.loading ? (
          <ActivityIndicator accessibilityLabel="Loading your Closet" />
        ) : options.length === 0 ? (
          <>
            <Text style={styles.hint} testID={`${testID}-no-options`}>{ELISE_REPLACEMENT_COPY.noOptions}</Text>
            <VtoClosetGrowthPrompt placement="replacement" />
          </>
        ) : (
          <>
            <Text style={styles.kind}>{ELISE_REPLACEMENT_COPY.options}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
              {options.map((option) => (
                <Pressable
                  key={option.closetItemId}
                  onPress={() => void pick(option)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={option.title}
                  style={styles.option}
                  testID={`${testID}-option-${option.closetItemId}`}
                >
                  {option.thumbnailUri ? <Image source={{ uri: option.thumbnailUri }} style={styles.thumb} accessibilityIgnoresInvertColors /> : <View style={styles.thumb} />}
                  <Text style={styles.optionTitle} numberOfLines={2}>{option.title}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </>
        )
      ) : null}
      {notice ? <Text style={styles.hint}>{notice}</Text> : null}

      {proposal ? (
        <View style={styles.proposal} testID={`${testID}-proposal`}>
          <Text style={styles.kind}>{ELISE_REPLACEMENT_COPY.original}</Text>
          <Text style={styles.body} testID={`${testID}-before`}>{name(proposal.originalIdentity, SLOT_LABEL[proposal.targetSlot])}</Text>
          <Text style={styles.kind}>{ELISE_REPLACEMENT_COPY.proposed}</Text>
          <Text style={styles.body} testID={`${testID}-after`}>{name(proposal.proposedIdentity, SLOT_LABEL[proposal.targetSlot])}</Text>
          {proposal.unchangedIdentities.length ? (
            <>
              <Text style={styles.kind}>{ELISE_REPLACEMENT_COPY.unchanged}</Text>
              {proposal.unchangedIdentities.map((id) => <Text key={id} style={styles.body}>{name(id, 'Current piece')}</Text>)}
            </>
          ) : null}
          {proposal.removedIdentities.length ? (
            <>
              <Text style={styles.kind}>{ELISE_REPLACEMENT_COPY.removed}</Text>
              {proposal.removedIdentities.map((id) => <Text key={id} style={styles.body}>{name(id, 'Current piece')}</Text>)}
            </>
          ) : null}
          {proposal.eligibility.ok ? (
            <Text style={styles.hint} testID={`${testID}-result`}>
              {`${ELISE_REPLACEMENT_COPY.result}: ${'plan' in proposal.eligibility && proposal.eligibility.plan === 'outfit' ? 'top and bottom' : 'one piece'}. ${VTO_REPLACEMENT_COPY.notVisualizedYet}`}
            </Text>
          ) : (
            <Text style={styles.hint} testID={`${testID}-restriction`}>
              {`${ELISE_REPLACEMENT_COPY.restrictionPrefix} ${'reason' in proposal.eligibility ? ELISE_REPLACEMENT_COPY.restrictions[proposal.eligibility.reason] : ''}.`}
            </Text>
          )}
          <View style={styles.row}>
            {proposal.eligibility.ok ? (
              <Pressable onPress={() => decide('accept')} accessibilityRole="button" style={({ pressed }) => [styles.primary, pressed && styles.pressed]} testID={`${testID}-accept`}>
                <Text style={styles.primaryText}>{VTO_REPLACEMENT_COPY.accept}</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={() => decide('reject')} accessibilityRole="button" style={styles.secondary} testID={`${testID}-reject`}>
              <Text style={styles.secondaryText}>{VTO_REPLACEMENT_COPY.reject}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: SPACING.sm, padding: SPACING.md, gap: SPACING.xs, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline, backgroundColor: LUXURY.colors.ivory },
  title: { ...LUXURY.typography.body, fontSize: 16, color: LUXURY.colors.ink, letterSpacing: 0.5 },
  kind: { ...LUXURY.typography.body, fontSize: 10, letterSpacing: 1, color: LUXURY.colors.stone, textTransform: 'uppercase', marginTop: SPACING.xs },
  body: { ...LUXURY.typography.body, fontSize: 14, color: LUXURY.colors.ink },
  hint: { ...LUXURY.typography.body, fontSize: 12, color: LUXURY.colors.graphite },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, marginTop: SPACING.xs },
  primary: { minHeight: 44, justifyContent: 'center', paddingHorizontal: SPACING.md, borderRadius: RADIUS.md, backgroundColor: LUXURY.colors.plum },
  primaryText: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.ivory },
  secondary: { minHeight: 44, justifyContent: 'center', paddingHorizontal: SPACING.md, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.plum },
  secondaryText: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.plum },
  selected: { borderWidth: 1.5 },
  pressed: { opacity: 0.7 },
  options: { gap: SPACING.sm, paddingVertical: SPACING.xs },
  option: { width: 104, padding: SPACING.xs, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.border, backgroundColor: LUXURY.colors.warmWhite },
  thumb: { width: '100%', height: 104, borderRadius: RADIUS.sm, backgroundColor: LUXURY.colors.champagne },
  optionTitle: { ...LUXURY.typography.body, fontSize: 12, color: LUXURY.colors.ink },
  proposal: { marginTop: SPACING.sm, paddingTop: SPACING.sm, borderTopWidth: StyleSheet.hairlineWidth, borderColor: LUXURY.colors.hairline },
});
