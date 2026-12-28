/**
 * "Report this try-on" (VAL-02).
 *
 * Reuses the shared AI report sheet and the existing content_reports channel. It
 * sends identifiers, a reason and an optional note: never the picture, the
 * customer's photo or the garment. It starts no generation and spends nothing.
 *
 * WHY A PROVIDER IS MOUNTED HERE. The try-on result is a native Modal, and iOS does
 * not present the app-root report sheet over it (see ResultSurfaceModal). A provider
 * mounted inside the result owns a sheet that can be presented.
 */

import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { AiOutputReportProvider, useAiOutputReporting } from '../../contexts/AiOutputReportingContext';
import { LUXURY, SPACING } from '../../constants/theme';

function ReportLink({ requestId }: { requestId: string }) {
  const { openAiOutputReport } = useAiOutputReporting();
  return (
    <Pressable
      onPress={() => openAiOutputReport({ feature: 'Virtual Try-On', itemId: requestId })}
      style={styles.link}
      accessibilityRole="button"
      accessibilityLabel="Report this try-on image"
      testID="vto-report-result"
    >
      <Text style={styles.text}>Report this try-on</Text>
    </Pressable>
  );
}

export function VtoReportResult({ requestId }: { requestId: string | null }) {
  if (!requestId) return null;
  return (
    <AiOutputReportProvider>
      <ReportLink requestId={requestId} />
    </AiOutputReportProvider>
  );
}

const styles = StyleSheet.create({
  link: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.xs,
  },
  text: {
    ...LUXURY.typography.caption,
    color: LUXURY.colors.stone,
    textDecorationLine: 'underline',
  },
});
