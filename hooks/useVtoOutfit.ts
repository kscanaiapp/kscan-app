// VTO Evolution 2.0 -- outfit availability and owned lower-garment candidates.
//
// AVAILABILITY needs BOTH the build flag (EXPO_PUBLIC_VTO_OUTFIT_ENABLED, set
// in no EAS profile) and the remote `outfit.enabled` row. Until both agree,
// `available` is false and NOTHING else in this file runs: no Closet read, no
// media resolution. The server enforces the same remote row on every request.
//
// CANDIDATES are the customer's own Closet pieces whose category resolves to
// the lower slot, read through the same actor-scoped loader and the same owned
// launch resolver the single-garment Closet try-on already uses
// (app/closet/try-on.tsx). The server re-reads ownership and readiness for
// every request; nothing here is authority.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useVtoOutfitGates } from './useVtoOutfitGates';
import { captureActorScope, isActorScopeCurrent } from '../services/actorScope';
import { loadClosetTyped } from '../services/closetLibrary';
import { getClosetItemProjections, type ClosetItemProjection } from '../services/closetItemProjection';
import { ownedClosetVtoCategory, resolveOwnedClosetVtoInput } from '../services/vto/vtoOwnedGarment';
import {
  deriveVtoOutfitSlot,
  EMPTY_VTO_OUTFIT_SELECTION,
  isVtoOutfitAvailable,
  placeVtoOutfitGarment,
  removeVtoOutfitGarment,
  vtoGarmentIdentity,
  VTO_OUTFIT_COPY,
  type VtoOutfitGates,
  type VtoOutfitSelection,
} from '../services/vto/vtoOutfitSelection';
import {
  studioBeginGeneration,
  studioMarkPersonAuthorized,
  studioRecordResult,
  studioSetActiveSelection,
  studioSettlePending,
} from '../services/vto/vtoStudioSessionStore';
import type { VtoStudioPending } from '../services/vto/vtoStudioSession';
import { getVtoSnapshot, subscribeToVto } from '../services/vto/vtoRequestStore';
import type { VtoGarmentInput, VtoGenerationResult, VtoGenerationStatus } from '../types/vto';

export { useVtoOutfitGates };

export interface VtoOutfitCandidate {
  id: string;
  title: string;
  thumbnailUri: string | null;
  item: ClosetItemProjection;
}

export interface VtoOutfitCandidatesState {
  loading: boolean;
  candidates: VtoOutfitCandidate[];
  /** Resolves one candidate to a request-ready garment, or a reason it cannot
   *  be used right now (e.g. its photo has not synced). */
  resolve: (candidate: VtoOutfitCandidate) => Promise<
    { ok: true; garment: VtoGarmentInput } | { ok: false; reason: string }
  >;
}

/** Owned lower garments, read only when `enabled`. */
export function useVtoOutfitBottomCandidates(enabled: boolean, gates: VtoOutfitGates): VtoOutfitCandidatesState {
  const [state, setState] = useState<{ loading: boolean; candidates: VtoOutfitCandidate[] }>({
    loading: false,
    candidates: [],
  });
  const scope = useMemo(() => captureActorScope(), [enabled]);

  useEffect(() => {
    if (!enabled) {
      setState({ loading: false, candidates: [] });
      return undefined;
    }
    let cancelled = false;
    const current = () => !cancelled && isActorScopeCurrent(scope);
    setState((prev) => ({ ...prev, loading: true }));
    void (async () => {
      try {
        const loaded = await loadClosetTyped(scope.actorId, { actorRequest: scope });
        if (!current()) return;
        if (!loaded.ok) {
          setState({ loading: false, candidates: [] });
          return;
        }
        const candidates = getClosetItemProjections(loaded.items)
          .filter((item) => deriveVtoOutfitSlot({
            productRef: item.id, imageUrl: '', category: ownedClosetVtoCategory(item), brand: null, commerceSource: null,
          }, gates) === 'bottom')
          .slice(0, 24)
          .map((item) => ({
            id: item.id,
            title: item.title ?? 'Closet piece',
            thumbnailUri: item.thumbnailUri ?? item.imageUri ?? null,
            item,
          }));
        setState({ loading: false, candidates });
      } catch {
        if (current()) setState({ loading: false, candidates: [] });
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, scope, gates]);

  const resolve = useCallback(async (candidate: VtoOutfitCandidate) => {
    const result = await resolveOwnedClosetVtoInput(candidate.item);
    if (!isActorScopeCurrent(scope)) return { ok: false as const, reason: 'account_changed' };
    return result.ok === true ? { ok: true as const, garment: result.garment } : { ok: false as const, reason: result.reason };
  }, [scope]);

  return { ...state, resolve };
}

const BUSY: ReadonlySet<VtoGenerationStatus> = new Set<VtoGenerationStatus>(['preparing', 'generating', 'validating_result']);

export interface VtoSheetOutfitState {
  /** True only when both gates are open AND the launched garment is a top. */
  trayEnabled: boolean;
  selection: VtoOutfitSelection;
  /** The second garment for the request; undefined whenever the tray is off. */
  outfitBottom: VtoGarmentInput | undefined;
  candidates: VtoOutfitCandidate[];
  candidatesLoading: boolean;
  resolvingId: string | null;
  notice: string | null;
  chooseBottom: (candidate: VtoOutfitCandidate) => void;
  removeBottom: () => void;
}

/**
 * The VTO sheet's outfit state. With either gate closed it returns
 * `trayEnabled: false`, `outfitBottom: undefined`, reads nothing and records
 * nothing: the sheet is then exactly the single-garment sheet.
 *
 * Studio bookkeeping rides on the request store's own status transitions
 * rather than on the sheet's Generate gate, so the consent gate stays the one
 * and only path to a generation. A ticket is opened when a generation starts
 * (idle/ready -> busy), a success lands a look under that ticket, and any other
 * terminal state settles it so a late result can never land.
 */
export function useVtoSheetOutfit(
  garment: VtoGarmentInput,
  /**
   * VTO 2.1: a bottom the customer already chose on another surface (Recreate
   * a look, Wardrobe Gap). Used only when it really occupies the bottom slot
   * under the current gates; otherwise ignored.
   */
  initialBottom: VtoGarmentInput | null = null,
): VtoSheetOutfitState {
  // Read from the request store itself (the same store useVirtualTryOn reads),
  // so the sheet can compute `outfitBottom` BEFORE it calls useVirtualTryOn.
  const snapshot = useSyncExternalStore(subscribeToVto, getVtoSnapshot, getVtoSnapshot);
  const status: VtoGenerationStatus = snapshot.status;
  const result: VtoGenerationResult | null = snapshot.result;
  const hasPerson = snapshot.person !== null;
  const gates = useVtoOutfitGates();
  const available = isVtoOutfitAvailable(gates);
  const trayEnabled = available && deriveVtoOutfitSlot(garment, gates) === 'top';
  const candidatesState = useVtoOutfitBottomCandidates(trayEnabled, gates);
  const [chosenBottom, setBottom] = useState<VtoGarmentInput | null>(null);
  const bottom = garment.reviewContext
    ? (trayEnabled && initialBottom && deriveVtoOutfitSlot(initialBottom, gates) === 'bottom' ? initialBottom : null)
    : chosenBottom;
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const resolveTokenRef = useRef(0);

  const initialBottomKey = initialBottom ? vtoGarmentIdentity(initialBottom) : '';
  // A different launched garment, or a gate closing, drops the bottom (or
  // restores the externally chosen one, when it is still a valid bottom).
  useEffect(() => {
    resolveTokenRef.current += 1;
    setBottom(
      trayEnabled && initialBottom && deriveVtoOutfitSlot(initialBottom, gates) === 'bottom' ? initialBottom : null,
    );
    setResolvingId(null);
    setNotice(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by identity, not object
  }, [garment.productRef, trayEnabled, initialBottomKey]);

  const selection = useMemo<VtoOutfitSelection>(() => {
    if (!trayEnabled) return EMPTY_VTO_OUTFIT_SELECTION;
    return { ...EMPTY_VTO_OUTFIT_SELECTION, top: garment, bottom };
  }, [trayEnabled, garment, bottom]);

  // Keep the Studio's active selection in step (only while available).
  useEffect(() => {
    if (!available) return;
    const active = trayEnabled
      ? selection
      : (() => {
        const placed = placeVtoOutfitGarment(EMPTY_VTO_OUTFIT_SELECTION, garment, gates);
        return placed.ok ? placed.selection : EMPTY_VTO_OUTFIT_SELECTION;
      })();
    studioSetActiveSelection(active);
  }, [available, trayEnabled, selection, garment, gates]);

  useEffect(() => {
    if (available && hasPerson) studioMarkPersonAuthorized();
  }, [available, hasPerson]);

  const pendingRef = useRef<VtoStudioPending | null>(null);
  const prevStatusRef = useRef<VtoGenerationStatus>(status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (!available) {
      pendingRef.current = null;
      return;
    }
    if (BUSY.has(status) && !BUSY.has(prev)) {
      pendingRef.current = studioBeginGeneration();
      return;
    }
    if (BUSY.has(status)) return;
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    if (status === 'success' && result) studioRecordResult(pending, result);
    else studioSettlePending(pending);
  }, [available, status, result]);

  const chooseBottom = useCallback((candidate: VtoOutfitCandidate) => {
    if (!trayEnabled) return;
    const token = resolveTokenRef.current + 1;
    resolveTokenRef.current = token;
    setResolvingId(candidate.id);
    setNotice(null);
    void candidatesState.resolve(candidate).then((resolved) => {
      if (token !== resolveTokenRef.current) return;
      setResolvingId(null);
      if (!resolved.ok) {
        setNotice(VTO_OUTFIT_COPY.bottomUnavailable);
        return;
      }
      const placed = placeVtoOutfitGarment(
        { ...EMPTY_VTO_OUTFIT_SELECTION, top: garment, bottom },
        resolved.garment,
        gates,
      );
      if (placed.ok === false) {
        setNotice(placed.reason === 'inline_limit' ? VTO_OUTFIT_COPY.inlineLimit : VTO_OUTFIT_COPY.bottomUnavailable);
        return;
      }
      if (placed.slot !== 'bottom') {
        setNotice(VTO_OUTFIT_COPY.bottomUnavailable);
        return;
      }
      setBottom(placed.selection.bottom);
    });
  }, [trayEnabled, candidatesState, garment, bottom, gates]);

  const removeBottom = useCallback(() => {
    resolveTokenRef.current += 1;
    setResolvingId(null);
    setNotice(null);
    setBottom((current) => (current ? removeVtoOutfitGarment({ ...EMPTY_VTO_OUTFIT_SELECTION, bottom: current }, 'bottom').bottom : null));
  }, []);

  return {
    trayEnabled,
    selection,
    outfitBottom: trayEnabled && bottom ? bottom : undefined,
    candidates: candidatesState.candidates,
    candidatesLoading: candidatesState.loading,
    resolvingId,
    notice,
    chooseBottom,
    removeBottom,
  };
}
