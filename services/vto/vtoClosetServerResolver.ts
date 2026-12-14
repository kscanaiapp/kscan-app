// VTO 2.1 -- resolve server Closet ids to THIS actor's Closet garments.
//
// Elise's Complete the Look names owned pieces by their canonical server id
// (`closet:<uuid>`). The device knows its Closet by local client id, and the
// existing sync store maps one to the other per account. This resolver joins
// them READ-ONLY and then hands each match to the existing owned-garment
// resolver (vtoOwnedGarment.ts), which re-checks ownership, deletion, media
// readiness and category against the actor's own rows.
//
// Truthfulness: an id that is not in this actor's Closet now -- deleted, never
// synced, another account's, not ready -- resolves to nothing. It is never
// swapped for a similar piece. An account change mid-resolution returns an
// empty result.

import { captureActorScope, isActorScopeCurrent } from '../actorScope';
import { listClosetSyncEntries } from '../closet/closetSyncStore';
import { loadClosetTyped } from '../closetLibrary';
import { getClosetItemProjections, type ClosetItemProjection } from '../closetItemProjection';
import { resolveOwnedClosetVtoInput } from './vtoOwnedGarment';
import type { VtoGarmentInput } from '../../types/vto';

export interface VtoResolvedClosetGarment {
  garment: VtoGarmentInput;
  title: string;
  thumbnailUri: string | null;
}

export async function resolveVtoClosetGarmentsByServerId(
  serverIds: readonly string[],
): Promise<Map<string, VtoResolvedClosetGarment>> {
  const out = new Map<string, VtoResolvedClosetGarment>();
  const wanted = new Set(serverIds.map((id) => id.toLowerCase()));
  if (wanted.size === 0) return out;
  const scope = captureActorScope();
  if (!scope.actorId) return out;
  try {
    const [loaded, entries] = await Promise.all([
      loadClosetTyped(scope.actorId, { actorRequest: scope }),
      listClosetSyncEntries(scope.actorId),
    ]);
    if (!isActorScopeCurrent(scope) || !loaded?.ok) return out;
    const items: ClosetItemProjection[] = getClosetItemProjections(loaded.items);
    for (const item of items) {
      const serverId = entries[item.id]?.serverId;
      if (typeof serverId !== 'string' || !wanted.has(serverId.toLowerCase())) continue;
      const launch = await resolveOwnedClosetVtoInput(item);
      if (!isActorScopeCurrent(scope)) return new Map();
      if (launch.ok !== true || launch.garment.source?.type !== 'closet_item') continue;
      // The resolver must land on the SAME server garment Elise named.
      if (launch.garment.source.closetItemId.toLowerCase() !== serverId.toLowerCase()) continue;
      out.set(serverId.toLowerCase(), {
        garment: launch.garment,
        title: item.title ?? 'Closet piece',
        thumbnailUri: item.thumbnailUri ?? item.imageUri ?? null,
      });
    }
    return isActorScopeCurrent(scope) ? out : new Map();
  } catch {
    return new Map();
  }
}
