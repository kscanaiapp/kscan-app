// VTO Evolution 2.1 -- the customer's own garments as look options.
//
// Reads the actor's Closet through the SAME loader, projection and owned-launch
// resolver the VTO 2.0 bottom tray uses (read-only, actor-scoped, re-validated
// after every await). Options are listed from projections; a garment is only
// resolved into a launchable VtoGarmentInput when the customer picks it.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { captureActorScope, isActorScopeCurrent } from '../services/actorScope';
import { getClosetItemProjections, type ClosetItemProjection } from '../services/closetItemProjection';
import { loadClosetTyped } from '../services/closetLibrary';
import {
  getVtoClosetAvailability,
  subscribeVtoClosetAvailability,
  vtoClosetAvailabilityEpochFor,
} from '../services/vto/vtoClosetGrowth';
import { deriveVtoOutfitSlot, type VtoOutfitGates } from '../services/vto/vtoOutfitSelection';
import { ownedClosetVtoCategory, resolveOwnedClosetVtoInput } from '../services/vto/vtoOwnedGarment';
import type { VtoGarmentInput } from '../types/vto';

export const VTO_LOOK_OWNED_LIMIT = 48;

export interface VtoOwnedLookOption {
  /** The Closet projection's (local) id; the resolved garment carries the server id. */
  closetItemId: string;
  title: string;
  thumbnailUri: string | null;
  /** Provisional garment: identity, category and Closet source only. */
  garment: VtoGarmentInput;
  item: ClosetItemProjection;
}

export function provisionalOwnedGarment(item: ClosetItemProjection): VtoGarmentInput {
  return {
    productRef: `closet_item:${item.id}`,
    imageUrl: '',
    category: ownedClosetVtoCategory(item),
    brand: null,
    commerceSource: null,
    source: { type: 'closet_item', closetItemId: item.id },
  };
}

export function useVtoOwnedLookOptions(enabled: boolean, gates: VtoOutfitGates) {
  const [state, setState] = useState<{ loading: boolean; options: VtoOwnedLookOption[]; failed: boolean }>({
    loading: false, options: [], failed: false,
  });
  const scope = useMemo(() => captureActorScope(), [enabled]);
  // VTO 2.1 Closet growth: a committed add made from a growth action advances
  // this actor's availability epoch; the list re-reads the SAME loader once
  // (no polling, no second cache). The previous options stay on screen while
  // it loads, so a picked option or an open proposal is not reset.
  const closetAvailability = useSyncExternalStore(
    subscribeVtoClosetAvailability,
    getVtoClosetAvailability,
    getVtoClosetAvailability,
  );
  const refreshEpoch = vtoClosetAvailabilityEpochFor(closetAvailability, `${scope.actorId ?? 'anonymous'}#${scope.epoch}`);

  useEffect(() => {
    if (!enabled) {
      setState({ loading: false, options: [], failed: false });
      return undefined;
    }
    let cancelled = false;
    const current = () => !cancelled && isActorScopeCurrent(scope);
    setState((prev) => ({ ...prev, loading: true, failed: false }));
    void (async () => {
      try {
        const loaded = await loadClosetTyped(scope.actorId, { actorRequest: scope });
        if (!current()) return;
        if (!loaded.ok) {
          setState({ loading: false, options: [], failed: true });
          return;
        }
        const options = getClosetItemProjections(loaded.items)
          .filter((item) => Boolean(item.id))
          .map((item) => ({ item, garment: provisionalOwnedGarment(item) }))
          .filter(({ garment }) => deriveVtoOutfitSlot(garment, gates) !== null)
          .slice(0, VTO_LOOK_OWNED_LIMIT)
          .map(({ item, garment }) => ({
            closetItemId: item.id,
            title: item.title ?? 'Closet piece',
            thumbnailUri: item.thumbnailUri ?? item.imageUri ?? null,
            garment,
            item,
          }));
        setState({ loading: false, options, failed: false });
      } catch {
        if (current()) setState({ loading: false, options: [], failed: true });
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, scope, gates, refreshEpoch]);

  /** Resolve the picked item into the launchable garment, or a reason. */
  const resolve = useCallback(async (option: VtoOwnedLookOption) => {
    const result = await resolveOwnedClosetVtoInput(option.item);
    if (!isActorScopeCurrent(scope)) return { ok: false as const, reason: 'account_changed' };
    if (result.ok !== true) return { ok: false as const, reason: result.reason };
    // The resolver maps this item's local client id to its canonical server
    // id (so the ids differ by design); it must still be an owned Closet source.
    if (result.garment.source?.type !== 'closet_item') {
      return { ok: false as const, reason: 'identity_mismatch' };
    }
    return { ok: true as const, garment: result.garment };
  }, [scope]);

  return { ...state, resolve };
}
