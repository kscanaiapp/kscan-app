/**
 * "Report this suggestion" (ST-12).
 *
 * The reasons for an outfit or packing plan are written by a model, so every screen that
 * shows it needs the in-app report route Elise and Scan Results already have.
 * Opens the shared report sheet; sends an identifier, never the text or a photo.
 */

import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { useAiOutputReporting } from '../../contexts/AiOutputReportingContext';
import { LUXURY } from '../../constants/theme';

export function ReportOutfitReason({ targetId }: { targetId: string }) {
  const { openAiOutputReport } = useAiOutputReporting();
  return (
    <Pressable
      onPress={() => openAiOutputReport({ feature: 'StyleChat', itemId: targetId })}
      style={styles.link}
      accessibilityRole="button"
      accessibilityLabel="Report this outfit suggestion as offensive or unsafe"
      testID="report-outfit-reason"
    >
      <Text style={styles.text}>Report this suggestion</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  text: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
    textDecorationLine: 'underline',
  },
});
