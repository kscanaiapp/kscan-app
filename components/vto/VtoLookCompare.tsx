// VTO Evolution 2.0 -- Try-On Studio "Your looks" and side-by-side compare.
//
// Reads the in-memory Studio session and nothing else. Choosing looks to
// compare is a state change in services/vto/vtoStudioSession.ts, a module that
// cannot reach the VTO transport -- so comparing never creates a try-on.
// Every look keeps its own garments: "View item" opens the exact merchant
// listing that look was made from, and a look is labelled an AI visualization,
// never evidence of fit, size or ownership.

import React, { useSyncExternalStore } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { SecondaryButton } from '../luxury';
import { openExternalUrl } from '../../services/openExternalUrl';
import {
  resolveVtoStudioComparison,
  VTO_STUDIO_SESSION_COPY as COPY,
  type VtoStudioLook,
} from '../../services/vto/vtoStudioSession';
import {
  getVtoStudioSession,
  studioRemoveLook,
  studioToggleCompare,
  subscribeVtoStudioSession,
} from '../../services/vto/vtoStudioSessionStore';
import { VTO_OUTFIT_COPY } from '../../services/vto/vtoOutfitSelection';

export interface VtoLookCompareProps {
  /** Hands a look to the existing Save-to-Dressing-Room flow. Optional: when
   *  absent the save action is not shown. */
  onSaveLook?: (look: VtoStudioLook) => void;
  /** VTO 2.1: opens Elise with an editable message about this look. Optional:
   *  when absent the action is not shown. */
  onStyleLook?: (look: VtoStudioLook, notes?:string) => void;
  /** Renders the explicit Save-to-Dressing-Room control for a look. Supplied by
   *  the Studio so this component itself keeps zero persistence imports. */
  renderSave?: (look: VtoStudioLook) => React.ReactNode;
  testID?: string;
}

function openListing(url: string | null): void {
  // The shared guarded link-out (https only, no credentials, no private hosts).
  if (url) void openExternalUrl(url).catch(() => undefined);
}

function LookCard({ look, selected, onToggle, onSave, onStyle, saveControl, compact }: {
  look: VtoStudioLook;
  selected: boolean;
  onToggle: () => void;
  onSave?: () => void;
  onStyle?: () => void;
  saveControl?: React.ReactNode;
  compact: boolean;
}) {
  const shoppable = look.garments.filter((g) => g.productUrl);
  return (
    <View style={[styles.card, compact ? styles.cardCompact : null, selected ? styles.cardSelected : null]} testID={`vto-look-${look.id}`}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={`${COPY.compareTitle}: ${look.garments.map((g) => VTO_OUTFIT_COPY.slotLabels[g.slot]).join(' and ')}`}
      >
        <Image source={{ uri: look.dataUri }} style={styles.image} resizeMode="cover" accessibilityIgnoresInvertColors />
      </Pressable>
      <Text style={styles.badge}>{COPY.aiBadge.toUpperCase()}</Text>
      {look.garments.map((g) => (
        <Text key={`${look.id}-${g.slot}`} style={styles.garmentLine} numberOfLines={1}>
          {VTO_OUTFIT_COPY.slotLabels[g.slot]} · {g.brand ?? (g.kind === 'closet' ? 'Your Closet' : 'Selected piece')}
        </Text>
      ))}
      {shoppable.map((g) => (
        <Pressable
          key={`${look.id}-shop-${g.slot}`}
          onPress={() => openListing(g.productUrl)}
          accessibilityRole="link"
          style={styles.textAction}
        >
          <Text style={styles.textActionLabel}>{COPY.shop}: {VTO_OUTFIT_COPY.slotLabels[g.slot]}</Text>
        </Pressable>
      ))}
      {onSave ? (
        <Pressable onPress={onSave} accessibilityRole="button" style={styles.textAction}>
          <Text style={styles.textActionLabel}>{COPY.saveToDressingRoom}</Text>
        </Pressable>
      ) : null}
      {saveControl ?? null}
      {onStyle ? (
        <Pressable
          onPress={onStyle}
          accessibilityRole="button"
          accessibilityHint="Opens Elise with a message about this look that you can edit before sending"
          style={styles.textAction}
          testID={`vto-look-${look.id}-style`}
        >
          <Text style={styles.textActionLabel}>Style with Elise</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function VtoLookCompare({ onSaveLook, onStyleLook, renderSave, testID = 'vto-look-compare' }: VtoLookCompareProps) {
  const session = useSyncExternalStore(subscribeVtoStudioSession, getVtoStudioSession);
  // Re-read the live actor-bound session at press time. A removed,
  // expired or superseded result cannot seed a new conversation.
  const rendered = session;
  function refine(look: VtoStudioLook) {
    const session = getVtoStudioSession();
    const now = Date.now();
    if (session !== rendered || session.sessionId !== rendered.sessionId ||
      !session.looks.includes(look) || !look.dataUri || !look.requestId) return;
    const { entries, differingSlots } = resolveVtoStudioComparison(session, now);
    const pair = entries.flatMap(e => e.kind === 'look' && e.look.dataUri ? [e.look] : []);
    const previous = pair.length === 2 && pair.includes(look)
      ? pair.find(other => other.id !== look.id && other.requestId !== look.requestId) : undefined;
    const same = look.garments.filter(g => previous?.garments.some(p => p.identity === g.identity && p.slot === g.slot));
    const notes = previous ? [
      'Compare with my other selected look.',
      differingSlots.length ? 'Different selections: ' + differingSlots.join(', ') + '.' : '',
      same.length ? 'Keep the same ' + same.map(g => g.slot).join(' and ') + ' selection.' : '',
      'Visual preservation is unverified.',
    ].filter(Boolean).join(' ') : '';
    onStyleLook?.(look, notes);
  }
  const comparison = resolveVtoStudioComparison(session, Date.now());
  const compareLooks = comparison.entries.filter((e) => e.kind === 'look') as Array<{ kind: 'look'; look: VtoStudioLook }>;
  const isSelected = (id: string) => session.compare.some((c) => c.kind === 'look' && c.lookId === id);

  return (
    <View style={styles.container} testID={testID}>
      <Text style={styles.title} accessibilityRole="header">{COPY.looksTitle}</Text>
      {session.looks.length === 0 ? <Text style={styles.body}>{COPY.looksEmpty}</Text> : null}

      {compareLooks.length === 2 ? (
        <View testID={`${testID}-pair`}>
          <Text style={styles.subtitle}>{COPY.compareTitle}</Text>
          <View style={styles.pair}>
            {compareLooks.map(({ look }) => (
              <LookCard
                key={look.id}
                look={look}
                compact
                selected
                onToggle={() => studioToggleCompare({ kind: 'look', lookId: look.id })}
                onSave={onSaveLook ? () => onSaveLook(look) : undefined}
                onStyle={onStyleLook ? () => refine(look) : undefined}
                saveControl={renderSave ? renderSave(look) : undefined}
              />
            ))}
          </View>
          {comparison.differingSlots.length > 0 ? (
            <Text style={styles.body}>
              {COPY.differsLine}
              {comparison.differingSlots.map((slot) => VTO_OUTFIT_COPY.slotLabels[slot]).join(', ')}
            </Text>
          ) : null}
        </View>
      ) : session.looks.length > 1 ? <Text style={styles.body}>{COPY.compareHint}</Text> : null}

      <View style={styles.grid}>
        {session.looks.map((look) => (
          <View key={look.id} style={styles.gridItem}>
            <LookCard
              look={look}
              compact
              selected={isSelected(look.id)}
              onToggle={() => studioToggleCompare({ kind: 'look', lookId: look.id })}
              onSave={onSaveLook ? () => onSaveLook(look) : undefined}
              onStyle={onStyleLook ? () => refine(look) : undefined}
                saveControl={renderSave ? renderSave(look) : undefined}
            />
            <SecondaryButton title="Remove" onPress={() => studioRemoveLook(look.id)} testID={`${testID}-remove-${look.id}`} />
          </View>
        ))}
      </View>
      {session.looks.length > 0 ? <Text style={styles.disclaimer}>{COPY.disclaimer}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: SPACING.md },
  title: { ...LUXURY.typography.displayTitle, fontSize: 20, lineHeight: 26, color: LUXURY.colors.ink },
  subtitle: { ...LUXURY.typography.body, fontSize: 13, letterSpacing: 1.2, color: LUXURY.colors.graphite, marginBottom: SPACING.xs },
  body: { ...LUXURY.typography.body, fontSize: 14, lineHeight: 21, color: LUXURY.colors.graphite },
  pair: { flexDirection: 'row', gap: SPACING.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  gridItem: { width: '48%', gap: SPACING.xs },
  card: {
    flex: 1,
    gap: SPACING.xs,
    padding: SPACING.sm,
    borderRadius: RADIUS.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: LUXURY.colors.hairline,
    backgroundColor: LUXURY.colors.warmWhite,
  },
  cardCompact: { minWidth: 0 },
  cardSelected: { borderColor: LUXURY.colors.plum, borderWidth: 1.5 },
  image: { width: '100%', aspectRatio: 0.8, borderRadius: RADIUS.md, backgroundColor: LUXURY.colors.champagne },
  badge: { ...LUXURY.typography.body, fontSize: 10, letterSpacing: 1.4, color: LUXURY.colors.goldText },
  garmentLine: { ...LUXURY.typography.body, fontSize: 12, color: LUXURY.colors.ink },
  textAction: { minHeight: 44, justifyContent: 'center' },
  textActionLabel: { ...LUXURY.typography.body, fontSize: 13, color: LUXURY.colors.plum },
  disclaimer: { ...LUXURY.typography.body, fontSize: 12, lineHeight: 17, color: LUXURY.colors.stone },
});
