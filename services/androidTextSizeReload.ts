import { reloadAppAsync } from 'expo-modules-core';
import { Dimensions, PixelRatio, Platform } from 'react-native';

/**
 * React Native 0.81 redraws text at the new size when the Android text size changes, but keeps
 * the measurements it cached for the old one, so words are cut until the app is reopened.
 * Android has already rebuilt the screen by then; restarting the JavaScript drops the stale
 * measurements. iOS measures again by itself.
 */
export function installAndroidTextSizeReload(): void {
  if (Platform.OS !== 'android') return;
  const startedWith = PixelRatio.getFontScale();
  let reloading = false;
  Dimensions.addEventListener('change', ({ window }) => {
    if (reloading || window.fontScale === startedWith) return;
    reloading = true;
    void reloadAppAsync('Text size changed').catch(() => { reloading = false; });
  });
}
