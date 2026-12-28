import { supabase } from '../supabaseClient';
import { captureActorScope, isActorScopeCurrent } from '../actorScope';
import { getClosetSyncEntry } from '../closet/closetSyncStore';
import { resolveNamedVtoCategory, resolveVtoGarmentSlot, toCanonicalVtoCategory } from './vtoEligibility';
import type { ClosetItemProjection } from '../closetItemProjection';
import type { VtoGarmentInput } from '../../types/vto';

type OwnedGarmentLabels = Pick<ClosetItemProjection, 'category' | 'clothingType' | 'subtype' | 'title'>;

/** '' when a piece filed under "dress" could be a dress or a skirt (CX-14). */
export function ownedClosetVtoCategory(item: OwnedGarmentLabels): string {
  return toCanonicalVtoCategory(resolveNamedVtoCategory(item));
}

/** Filed as clothing we would try on, but its labels do not say what it is. */
function isUnclearGarment(item: OwnedGarmentLabels): boolean {
  return !ownedClosetVtoCategory(item)
    && [item.subtype, item.clothingType, item.category].some((label) => !!label);
}

/**
 * UI eligibility is advisory; never substitutes for server ownership/media checks.
 * An unclear garment keeps the control: the try-on screen says how to fix it.
 */
export function canOfferOwnedClosetVto(item: ClosetItemProjection): boolean {
  return !!item.id && (!!resolveVtoGarmentSlot(ownedClosetVtoCategory(item)) || isUnclearGarment(item));
}

export type OwnedVtoLaunch =
  | { ok: true; garment: VtoGarmentInput }
  | {
      ok: false;
      reason: 'account_changed' | 'missing_media' | 'unavailable' | 'unsupported_category' | 'unclear_garment' | 'edit_not_saved';
    };

/** Existing Closet client_id maps the visible item to its canonical server UUID.
 * Sends no local id as remote identity and creates no commerce or Closet copy.
 */
export async function resolveOwnedClosetVtoInput(item: ClosetItemProjection): Promise<OwnedVtoLaunch> {
  const scope = captureActorScope();
  if (!scope.actorId) return { ok: false, reason: 'account_changed' };
  if (isUnclearGarment(item)) return { ok: false, reason: 'unclear_garment' };
  const localCategory = ownedClosetVtoCategory(item);
  try {
    // Reuse the existing actor-partitioned sync identity/media evidence. This
    // also keeps the shared K+ upgrade gate reachable after membership lapses
    // and canonical Closet SELECT is consequently denied by RLS. Advisory
    // only: the server still re-reads ownership and readiness for every request.
    const entry = await getClosetSyncEntry(scope.actorId, item.id);
    if (!isActorScopeCurrent(scope)) return { ok: false, reason: 'account_changed' };
    if (entry?.state !== 'pending_delete' && entry?.mediaState === 'ready'
      && typeof entry.serverId === 'string' && UUID.test(entry.serverId)) {
      const saved = !item.updatedAt || entry.syncedLocalUpdatedAt === item.updatedAt;
      if (saved) return buildLaunch(item, entry.serverId, localCategory);
      // The server tries on what IT holds. After an unsaved edit that can still be
      // the old kind of garment, so the two must agree before anything is paid for.
      const { row, error } = await readServerRow(scope.actorId, item.id);
      if (!isActorScopeCurrent(scope)) return { ok: false, reason: 'account_changed' };
      if (error) return { ok: false, reason: 'unavailable' };
      // Not readable without K+: the shared upgrade path follows, and the server decides.
      if (row && resolveVtoGarmentSlot(serverCategory(row)) !== resolveVtoGarmentSlot(localCategory)) {
        return { ok: false, reason: 'edit_not_saved' };
      }
      return buildLaunch(item, entry.serverId, localCategory);
    }
    const { row, error } = await readServerRow(scope.actorId, item.id);
    if (!isActorScopeCurrent(scope)) return { ok: false, reason: 'account_changed' };
    if (error) return { ok: false, reason: 'unavailable' };
    if (!row || row.user_id !== scope.actorId || row.deleted_at != null
      || !UUID.test(row.id)) {
      return { ok: false, reason: 'missing_media' };
    }
    const category = serverCategory(row);
    if (!resolveVtoGarmentSlot(category)) return { ok: false, reason: 'unsupported_category' };
    if (row.media_status !== 'ready') return { ok: false, reason: 'missing_media' };
    return buildLaunch(item, row.id, category);
  } catch { return { ok: false, reason: isActorScopeCurrent(scope) ? 'unavailable' : 'account_changed' }; }
}

async function readServerRow(actorId: string, clientId: string) {
  const { data: row, error } = await supabase.from('user_closet_items')
    .select('id,user_id,title,category,clothing_type,subtype,media_status,deleted_at')
    .eq('user_id', actorId).eq('client_id', clientId).is('deleted_at', null).maybeSingle();
  return { row, error };
}

function serverCategory(row: { title: string; category: string | null; clothing_type: string | null; subtype: string | null }): string {
  return ownedClosetVtoCategory({ title: row.title, category: row.category, clothingType: row.clothing_type, subtype: row.subtype });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function buildLaunch(item: ClosetItemProjection, id: string, category: string): OwnedVtoLaunch {
  if (!resolveVtoGarmentSlot(category)) return { ok: false, reason: 'unsupported_category' };
  return { ok: true, garment: {
    source: { type: 'closet_item', closetItemId: id },
    productRef: `closet_item:${id}`, category,
    // Display-only. The transport sends ONLY source, never this local image.
    imageUrl: item.imageUri ?? item.thumbnailUri ?? '',
    ownedMediaReady: true, brand: item.brand, commerceSource: null,
  } };
}
