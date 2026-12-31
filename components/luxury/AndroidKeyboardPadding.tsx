import React from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';

/**
 * Wrap a ScrollView that has `automaticallyAdjustKeyboardInsets`. That prop makes iOS inset the
 * ScrollView and bring the focused field into view, but Android ignores it, and an edge-to-edge
 * Android window no longer resizes for the keyboard. This adds the missing Android half.
 */
export function AndroidKeyboardPadding({ children }: { children: React.ReactNode }) {
  return (
    <KeyboardAvoidingView
      style={styles.fill}
      behavior={Platform.OS === 'android' ? 'padding' : undefined}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
