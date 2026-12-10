/**
 * Person-image intake for VTO.
 *
 * PRIVACY POSTURE (honest, not aspirational):
 *   - The user explicitly picks the photo for THIS operation. Nothing is
 *     auto-selected -- not the profile avatar, not the Elise avatar, not a
 *     Closet photo, not a previous try-on.
 *   - The picked image is re-encoded through prepareImageForPrivacyUpload,
 *     which genuinely strips EXIF/metadata by producing a fresh JPEG
 *     derivative. That is the ONLY privacy claim this path earns.
 *   - It does NOT mask faces. A recognizable image of the user reaches the
 *     generation provider. This is not zero-knowledge and must never be
 *     described as such (see docs/vto-foundation.md).
 *   - The derivative lives in the app cache for the duration of the
 *     operation and is deleted by releaseVtoPersonInput. K Scan writes no
 *     durable copy, no history row, and no Storage object.
 *
 * services/privacyImageSanitizer.js is deliberately NOT used here: it is a
 * passthrough that returns its input unchanged, so it would give the
 * appearance of sanitation without performing any.
 *
 * WHY THERE IS NO PRE-PICKER PERMISSION GATE (VTO Android repair).
 *
 * launchImageLibraryAsync opens the OS photo picker -- Android's Photo Picker
 * on 13+, and the SAF document picker below that. Both hand back exactly the
 * one item the user tapped, and neither requires the app to hold a
 * media-library permission: that is the entire point of a system picker.
 *
 * Asking first was not merely redundant on Android, it was closed. This app
 * declares no READ_MEDIA_IMAGES, and app.json BLOCKS both
 * READ_EXTERNAL_STORAGE and WRITE_EXTERNAL_STORAGE (deliberately -- see the
 * privacy posture above). So there was no permission for the OS to grant,
 * requestMediaLibraryPermissionsAsync() could not return 'granted', and every
 * VTO person-photo selection terminated at 'permission_denied' before the
 * picker ever opened -- with a dialog telling the user to fix it in Settings,
 * where there was nothing to fix. Broadening the manifest to satisfy the gate
 * would trade a working picker for a permission the feature does not need;
 * removing the gate is the repair.
 *
 * The user still explicitly chooses the photo, and it is still re-encoded and
 * still deleted -- dropping the gate changes who is asked, not what is done.
 */

import * as ImagePicker from 'expo-image-picker';

import {
  cleanupSanitizedImage,
  compressSanitizedImageForAnalysis,
  prepareImageForPrivacyUpload,
  PrivacyPrepareError,
} from '../privacyImageUpload';
import { assessVtoPersonPhotoFrame, type VtoPhotoQualityCode } from './vtoPhotoQuality';
import { adoptVtoMediaFile, forgetVtoMediaFile } from './vtoMediaCache';
import type { VtoPersonInput } from '../../types/vto';

/** Working resolution handed to the provider. Bounded for payload safety and
 *  latency, not copied from any vendor's documented limit. */
export const VTO_PERSON_MAX_DIMENSION = 1024;
export const VTO_PERSON_JPEG_QUALITY = 0.8;

/** Transport bound on the base64 person payload (~1.5 MB of image bytes).
 *  A generous safety ceiling: it exists to reject absurd payloads, not to
 *  encode a provider's requirement. The server enforces the same bound. */
export const VTO_PERSON_PAYLOAD_MAX_CHARS = 2_000_000;

export const VTO_PERSON_SANITIZER_MODE = 'metadata-stripped-reencode' as const;

export type VtoPersonPickOutcome =
  | { ok: true; person: VtoPersonInput }
  | { ok: false; reason: 'cancelled' | 'invalid_person_input'; quality?: VtoPhotoQualityCode };

type Picker = Pick<typeof ImagePicker, 'launchImageLibraryAsync'>;

/**
 * Opens the system photo picker and returns a sanitized, ephemeral person
 * input. Cancellation is a no-op outcome, never an error state.
 */
export async function pickVtoPersonInput(
  deps?: {
    picker?: Picker;
    prepare?: typeof prepareImageForPrivacyUpload;
    /** VTO 2.1: refuse photos whose FRAME fails vtoPhotoQuality, before any re-encode. */
    qualityChecks?: boolean;
  },
): Promise<VtoPersonPickOutcome> {
  const picker = deps?.picker ?? ImagePicker;
  const prepare = deps?.prepare ?? prepareImageForPrivacyUpload;

  // Straight to the system picker: no pre-permission gate. See the header.
  const picked = await picker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 1,
    allowsEditing: false,
    allowsMultipleSelection: false,
  });
  if (picked?.canceled || !picked?.assets?.[0]?.uri) {
    return { ok: false, reason: 'cancelled' };
  }

  if (deps?.qualityChecks === true) {
    const frame = assessVtoPersonPhotoFrame({ width: picked.assets[0].width, height: picked.assets[0].height });
    // Refused before re-encode, upload or reservation: nothing was created.
    if (frame.ok === false) return { ok: false, reason: 'invalid_person_input', quality: frame.code };
  }

  try {
    const asset = picked.assets[0];
    const prepared = await prepare(asset.uri, {
      maxDimension: VTO_PERSON_MAX_DIMENSION,
      quality: VTO_PERSON_JPEG_QUALITY,
      // The picker already measured the source. Handing the dimensions over is
      // what makes VTO_PERSON_MAX_DIMENSION a bound on the LONGEST edge rather
      // than on the width: without them a tall portrait came back over three
      // times this bound on its height, and a small photo was upscaled into a
      // larger payload than the one the user actually chose.
      sourceWidth: typeof asset.width === 'number' ? asset.width : null,
      sourceHeight: typeof asset.height === 'number' ? asset.height : null,
    });
    if (!prepared.policy.metadataStripped) {
      // The sanitizer must not be believed on its own say-so: if it reports
      // it did not strip metadata, the image does not leave the device.
      await cleanupSanitizedImage(prepared.sanitizedUri);
      return { ok: false, reason: 'invalid_person_input' };
    }
    // Move the derivative into VTO's own cache namespace so a process death
    // cannot orphan it beyond reach of the startup sweep. Fails soft: on
    // failure this is the manipulator path, unchanged and still usable.
    const sanitizedUri = (await adoptVtoMediaFile(prepared.sanitizedUri, 'person')) ?? prepared.sanitizedUri;
    return {
      ok: true,
      person: {
        source: 'photo_library',
        sanitizedUri,
        width: prepared.width ?? null,
        height: prepared.height ?? null,
        metadataStripped: true,
        sanitizerVersion: prepared.policy.sanitizerVersion,
      },
    };
  } catch (err) {
    if (err instanceof PrivacyPrepareError) {
      return { ok: false, reason: 'invalid_person_input' };
    }
    return { ok: false, reason: 'invalid_person_input' };
  }
}

export type VtoPersonPayloadOutcome =
  | { ok: true; dataUri: string; transientUri: string }
  | { ok: false; reason: 'invalid_person_input' };

/**
 * Produces the transient transport payload for a sanitized person image.
 * The base64 exists for the duration of one request and is never persisted,
 * logged, or attached to any other K Scan surface.
 */
export async function buildVtoPersonPayload(
  person: VtoPersonInput,
  deps?: { compress?: typeof compressSanitizedImageForAnalysis },
): Promise<VtoPersonPayloadOutcome> {
  const compress = deps?.compress ?? compressSanitizedImageForAnalysis;
  let transientUri: string | null | undefined;
  try {
    const { base64, uri } = await compress(person.sanitizedUri, {
      width: VTO_PERSON_MAX_DIMENSION,
      quality: VTO_PERSON_JPEG_QUALITY,
      // Same bound, same reason as the pick path above. These are the sanitized
      // derivative's own dimensions, which is exactly the source of this step.
      sourceWidth: person.width,
      sourceHeight: person.height,
    });
    transientUri = (await adoptVtoMediaFile(uri, 'payload')) ?? uri;
    if (typeof base64 !== 'string' || base64.length > VTO_PERSON_PAYLOAD_MAX_CHARS) {
      // The compression SUCCEEDED and wrote a file; only the payload is
      // unusable. Returning here without deleting it -- as this path did --
      // leaked a second image derivative on exactly the inputs most likely to
      // produce one, since an oversized base64 means an oversized file. The
      // caller never learns the URI on a failure, so this is the only place
      // that can release it.
      await releaseVtoPersonInput(transientUri);
      return { ok: false, reason: 'invalid_person_input' };
    }
    return { ok: true, dataUri: base64, transientUri };
  } catch {
    // A throw AFTER a successful compress (adoption, or any validation added
    // later) must not leak the derivative either.
    if (transientUri) await releaseVtoPersonInput(transientUri);
    return { ok: false, reason: 'invalid_person_input' };
  }
}

/** Deletes every cache derivative created for one VTO operation. Safe to call
 *  more than once and on partially-built inputs. */
export async function releaseVtoPersonInput(
  ...uris: Array<string | null | undefined>
): Promise<void> {
  for (const uri of uris) {
    if (!uri) continue;
    try {
      await cleanupSanitizedImage(uri);
    } catch {
      // Releasing media is best-effort by definition, and this is called from
      // failure paths and from fire-and-forget store teardown. The shipping
      // cleanupSanitizedImage already swallows its own errors -- but a
      // fail-closed guarantee that depends on a collaborator's internal error
      // handling is not a guarantee. An undeletable file is a leaked cache
      // entry the startup sweep will collect; it is never a crashed try-on.
    }
    // Deregister AFTER the attempt: a name kept in the process-owned set would
    // be skipped by every later sweep, which is only correct while the file is
    // live. Deregistering an undeleted file is the safe direction -- the next
    // sweep reconsiders it.
    forgetVtoMediaFile(uri);
  }
}
