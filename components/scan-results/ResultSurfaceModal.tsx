import React, { useEffect, useRef, useState } from 'react';
import { Modal, Platform } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { AiOutputReportProvider } from '../../contexts/AiOutputReportingContext';
import { useVtoSessionStatus } from '../../hooks/useVtoSessionStatus';

interface ResultSurfaceModalProps {
  onRequestClose: () => void;
  /**
   * Rendered as the LAST child INSIDE this native Modal. Anything that has to
   * appear above the scan result (the "Add to Dressing Room" sheet) must be
   * mounted through here, never as a sibling of the result surface.
   */
  overlay?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * A try-on that unmounting would cancel. A FINISHED one is not listed: its picture
 * stays in the store and Try It On shows it again without a new request, and the
 * store keeps reporting 'success' long after the customer has closed it.
 */
const RUNNING_TRY_ON = new Set(['preparing', 'generating', 'validating_result']);

/**
 * Whether buttons on the result that open another screen have to wait. On iOS the
 * result covers that screen for as long as a try-on is running (THE ONE EXCEPTION
 * below), so the tap would look ignored. Android shows the opened screen at once.
 */
export function useNavigationHeldByTryOn(): boolean {
  const { status } = useVtoSessionStatus();
  return Platform.OS === 'ios' && RUNNING_TRY_ON.has(status);
}

/**
 * Whether the result should be presented right now.
 *
 * A pushed route does not remove a Modal: on iOS the new screen opens underneath
 * it. So the result steps aside while its own screen is not focused and comes
 * back on return.
 *
 * THE ONE EXCEPTION. A hidden Modal unmounts its children, and unmounting a running
 * try-on cancels it. While one is running in here the surface stays up, and steps
 * aside as soon as it ends. Once the surface has stepped aside it stays that way
 * until it is focused again, so a try-on started on the screen in front cannot
 * bring it back.
 */
function useResultPresentation() {
  const focused = useIsFocused();
  const tryOnRunning = RUNNING_TRY_ON.has(useVtoSessionStatus().status);
  const steppedAside = useRef(false);
  if (focused) steppedAside.current = false;
  else if (!tryOnRunning) steppedAside.current = true;
  const visible = !steppedAside.current;

  // Android drops the dialog when the screen under it is detached and shows it again
  // only when a native property of the Modal changes. A surface that was kept gets
  // one on return. Never a new `key`: that would unmount, and cancel, the try-on.
  const [presentation, setPresentation] = useState(0);
  const keptWhileAway = useRef(false);
  useEffect(() => {
    if (!focused) {
      keptWhileAway.current = visible;
    } else if (keptWhileAway.current) {
      keptWhileAway.current = false;
      if (Platform.OS === 'android') setPresentation((value) => value + 1);
    }
  }, [focused, visible]);

  return { visible, presentation };
}

/**
 * The native Modal both scan-result surfaces (ScanResultV2 and AnalysisCard)
 * render inside.
 *
 * WHY THE OVERLAY LIVES INSIDE IT. On iOS a Modal is presented from the view
 * controller that CONTAINS its host view: React Native's
 * RCTModalHostViewComponentView presents from `[self reactViewController]`, and
 * Libraries/Modal/Modal.js keeps no stack or queue. A Modal that is a SIBLING of
 * this one therefore resolves to the controller that is already presenting it,
 * UIKit refuses to present a second view controller from there, and React Native
 * is never told, so the tap looks like a no-op. A Modal declared inside this one
 * resolves to this Modal's own controller and presents normally. Android stacks
 * Dialogs and never needed the nesting; it is harmless there.
 *
 * THE REPORT SHEET IS THE SAME CASE. "Report Response" opens a sheet that is itself
 * a Modal, owned by AiOutputReportProvider, which the app mounts once at the root
 * above the navigator. Opened from inside this Modal, that root sheet is a sibling
 * again and iOS never presents it. So a provider is nested here: its sheet is a
 * descendant of this Modal, and everything below that calls useAiOutputReporting()
 * resolves the NEAREST provider, this one. The app-root provider is untouched and
 * keeps serving screens that are not a Modal (StyleChat).
 *
 * Regression tests: __tests__/iosScanResultSheetNesting.test.js and
 * __tests__/resultSurfaceNavigation.test.js.
 */
export function ResultSurfaceModal({ onRequestClose, overlay, children }: ResultSurfaceModalProps) {
  const { visible, presentation } = useResultPresentation();
  return (
    <Modal
      testID={`result-surface-${presentation}`}
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={onRequestClose}
    >
      <AiOutputReportProvider>{children}</AiOutputReportProvider>
      {overlay}
    </Modal>
  );
}
