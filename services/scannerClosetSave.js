/**
 * Add to Closet from a live scan result.
 *
 * The same promotion Recent Scans offers, reached by the saved scan's id. There is
 * no second save path: the scan record is read back from the current account's own
 * library, and closetPromotion decides identity, duplicates and media.
 */
import { loadLibrary } from './library';
import { isScanPromoted, promoteScanToCloset } from './closetPromotion';
import { createActorRequest, isActorRequestCurrent } from './actorContext';
import { noteClosetItemSaved } from './closet/closetSyncCoordinator';

async function readOwnScan(scanId, actorId) {
  if (!scanId) return null;
  return (await loadLibrary(actorId)).find((scan) => scan.id === scanId) ?? null;
}

export async function isScanInCloset(scanId) {
  const actorRequest = createActorRequest();
  const scan = await readOwnScan(scanId, actorRequest.actorId);
  if (!scan) return false;
  const promoted = await isScanPromoted(scan, actorRequest.actorId);
  return promoted && isActorRequestCurrent(actorRequest);
}

/** `saveScanFirst` saves a result that is not in Recent Scans yet and returns its id. */
export async function addScanToCloset({ scanId, saveScanFirst }) {
  const actorRequest = createActorRequest();
  const ownerId = actorRequest.actorId;
  const savedId = scanId ?? (await saveScanFirst?.()) ?? null;
  if (!isActorRequestCurrent(actorRequest)) return { ok: false, reason: 'stale_actor_context' };
  const scan = await readOwnScan(savedId, ownerId);
  if (!scan) return { ok: false, reason: 'scan_not_saved' };

  const result = await promoteScanToCloset({ scan, actorRequest, ownerId });
  if (result.ok && isActorRequestCurrent(actorRequest)) {
    void noteClosetItemSaved(ownerId, result.item?.id);
  }
  return result;
}
