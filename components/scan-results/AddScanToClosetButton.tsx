import React from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { LUXURY, RADIUS, SPACING } from '../../constants/theme';
import { addScanToCloset, isScanInCloset } from '../../services/scannerClosetSave';

type Props = {
  scanId: string | null;
  /** Saves a result that is not in Recent Scans yet and returns its id. */
  saveScanFirst?: () => Promise<string | null>;
};

const FAILURES: Record<string, string> = {
  android_requires_authenticated_actor: 'Sign in to save items to your Closet.',
  no_local_media_to_promote: 'This scan has no image saved on this device yet.',
};

/** Same wording and states as the Recent Scan card. Key it by garment. */
export function AddScanToClosetButton({ scanId, saveScanFirst }: Props) {
  const [state, setState] = React.useState<'idle' | 'saving' | 'saved'>('idle');
  const savingRef = React.useRef(false);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  React.useEffect(() => {
    let live = true;
    isScanInCloset(scanId)
      .then((inCloset) => { if (live && inCloset) setState('saved'); })
      .catch(() => null);
    return () => { live = false; };
  }, [scanId]);

  const add = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setState('saving');
    const result = await addScanToCloset({ scanId, saveScanFirst })
      .catch((): { ok: boolean; reason?: string } => ({ ok: false }));
    savingRef.current = false;
    if (!mountedRef.current) return;
    setState(result.ok ? 'saved' : 'idle');
    if (!result.ok) {
      Alert.alert(
        'Could not add to Closet',
        FAILURES[result.reason ?? ''] ?? 'This item could not be added. Please try again.',
      );
    }
  };

  const saved = state === 'saved';
  return (
    <TouchableOpacity
      style={[styles.button, saved && styles.saved]}
      onPress={add}
      disabled={state !== 'idle'}
      activeOpacity={0.86}
      accessibilityRole="button"
      accessibilityState={{ disabled: state !== 'idle', busy: state === 'saving' }}
      accessibilityLabel={saved ? 'This item is in your Closet' : 'Add this item to your Closet'}
      testID={saved ? 'add-to-closet-saved' : 'add-to-closet'}
    >
      <Text style={styles.text}>
        {saved ? 'In Your Closet' : state === 'saving' ? 'Adding…' : 'Add to Closet'}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    width: '100%',
    minHeight: 52,
    borderRadius: RADIUS.pill,
    borderWidth: 1.5,
    borderColor: LUXURY.colors.gold,
    backgroundColor: 'transparent',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: SPACING.lg,
  },
  saved: { borderColor: LUXURY.colors.plum },
  text: { ...LUXURY.typography.ctaSecondary, textAlign: 'center' },
});
