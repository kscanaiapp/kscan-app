export { readOutfitReview } from '../../services/style-chat/outfitReview';
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LUXURY, SPACING } from '../../constants/theme';
import { useVtoOutfitControls } from '../../hooks/useVtoOutfitGates';
import { isActorScopeCurrent } from '../../services/actorScope';
import { type Choice, resolveChoice, type Review } from '../../services/style-chat/outfitReview';
import { resolveVtoClosetGarmentsByServerId } from '../../services/vto/vtoClosetServerResolver';
import { studioStartSelection } from '../../services/vto/vtoStudioSessionStore';
import { TryItOnEntry } from '../vto/TryItOnEntry';

export function OutfitReview({ review }: { review: Review }) {
  const { gates } = useVtoOutfitControls();
  const [state, setState] = useState<
    { key: string; busy: boolean; result: ReturnType<typeof resolveChoice> }
  >();
  const sequence = useRef(0);
  useEffect(() => () => {
    sequence.current++;
  }, [review.scope]);
  if (!isActorScopeCurrent(review.scope)) return null;
  async function select(choice: Choice) {
    if (!isActorScopeCurrent(review.scope)) return;
    const token = ++sequence.current;
    setState({ key: choice.key, busy: true, result: null });
    const ids = choice.pieces.flatMap((p) => p.closetId ? [p.closetId] : []);
    const owned = await resolveVtoClosetGarmentsByServerId(ids).catch(() => new Map());
    if (sequence.current === token && isActorScopeCurrent(review.scope)) {
      setState({
        key: choice.key,
        busy: false,
        result: resolveChoice(choice, gates, owned, review.scope.requestId),
      });
    }
  }
  return (
    <View style={styles.container}>
      {review.turns.map((turn, index) => (
        <View key={turn.title + index}>
          <Text style={styles.title}>{turn.title}</Text>
          <Text style={styles.detail}>{turn.summary}</Text>
          {turn.choices.length === 0 && (
            <Text style={styles.detail}>Styling ideas only. Ask Elise for another combination.</Text>
          )}
          {gates.buildEnabled && gates.remoteEnabled && turn.choices.map((choice) => {
            const selected = state?.key === choice.key;
            const result = selected ? state?.result : null;
            return (
              <View key={choice.key}>
                <Pressable
                  accessibilityRole='button'
                  accessibilityState={{ selected, busy: selected && state?.busy }}
                  style={styles.action}
                  disabled={state?.busy}
                  onPress={() => void select(choice)}
                >
                  <Text style={styles.title}>{choice.label}</Text>
                </Pressable>
                {choice.extra.length > 0 && (
                  <Text style={styles.detail}>Styling only: {choice.extra.join(', ')}.</Text>
                )}
                {selected && !result && (
                  <Text accessibilityLiveRegion='polite' style={styles.detail}>
                    {state?.busy
                      ? 'Checking your selection…'
                      : 'This selection is unavailable. Choose another look or check your Closet.'}
                  </Text>
                )}
                {result && (
                  <TryItOnEntry
                    key={choice.key}
                    garment={result.primary}
                    garmentTitle={turn.title}
                    surface='product'
                    initialOutfitBottom={result.bottom}
                    origin={result.primary.source?.type === 'closet_item' ? 'closet_item' : 'elise'}
                    onOpen={() => {
                      if (isActorScopeCurrent(review.scope)) studioStartSelection(result.selection);
                    }}
                  />
                )}
              </View>
            );
          })}
        </View>
      ))}
      {!!review.guidance && <Text style={styles.detail}>{review.guidance}</Text>}
    </View>
  );
}
const styles = StyleSheet.create({
  container: { gap: SPACING.md, paddingVertical: SPACING.sm },
  action: { minHeight: 48, justifyContent: 'center' },
  title: { ...LUXURY.typography.body, color: LUXURY.colors.plum, fontSize: 16 },
  detail: { ...LUXURY.typography.body, color: LUXURY.colors.graphite, fontSize: 14 },
});
