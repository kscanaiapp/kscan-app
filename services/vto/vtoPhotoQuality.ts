// VTO 2.1 Phase B -- pre-generation photo checks (frame only).
//
// WHAT IS CHECKED. Properties of the PICTURE, never of the person in it:
// its pixel size and its frame aspect ratio, read from the system picker's own
// measurements BEFORE the photo is re-encoded, sent or any attempt is
// reserved. A refused photo costs nothing and the customer is told why.
//
// WHAT IS NOT CHECKED, AND WHY.
//   - Body shape, size, skin tone, pose or any attribute of the person: never.
//     A check that could refuse a body is out of scope by design.
//   - Blur / focus: needs either pixel decoding or a model call. A model call
//     purely to pre-screen would be an unnecessary inference, so blur is left
//     to the provider's own refusal path (provider_rejected_input).
//   - Cropping of the person (head or feet cut off): needs person detection;
//     same reason.
//   - Container / type: the picker offers images only, and every pick is
//     re-encoded to JPEG (vtoPersonInput.ts); an undecodable file throws there
//     and is refused as invalid_person_input. Oversize payloads are refused by
//     VTO_PERSON_PAYLOAD_MAX_CHARS. Slot conflicts and stale garment refs are
//     refused by composeVtoLook / the Studio ticket before any request.
//
// THRESHOLDS ARE PROVISIONAL. They are conservative frame bounds chosen so an
// ordinary phone photo always passes; they are not derived from provider
// evaluation (none has been run) and make no claim about result quality.

export const VTO_PHOTO_MIN_SHORT_EDGE_PX = 480;
/** Longest edge / shortest edge. A 9:21 phone screenshot is 2.33 and passes. */
export const VTO_PHOTO_MAX_ASPECT = 2.5;

export type VtoPhotoQualityCode = 'too_small' | 'extreme_aspect';

export type VtoPhotoFrameAssessment =
  | { ok: true; assessed: boolean }
  | { ok: false; code: VtoPhotoQualityCode };

export function assessVtoPersonPhotoFrame(input: { width: unknown; height: unknown }): VtoPhotoFrameAssessment {
  const w = input.width; const h = input.height;
  if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    // Unknown size: nothing to judge, so nothing is refused here. Later
    // checks (re-encode, payload bound, provider) still apply.
    return { ok: true, assessed: false };
  }
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  if (short < VTO_PHOTO_MIN_SHORT_EDGE_PX) return { ok: false, code: 'too_small' };
  if (long / short > VTO_PHOTO_MAX_ASPECT) return { ok: false, code: 'extreme_aspect' };
  return { ok: true, assessed: true };
}

export const VTO_PHOTO_QUALITY_COPY: Readonly<Record<VtoPhotoQualityCode, { title: string; body: string }>> = Object.freeze({
  too_small: {
    title: 'Photo too small',
    body: 'That photo is too low-resolution for a try-on. Choose a larger, uncropped photo of yourself.',
  },
  extreme_aspect: {
    title: 'Photo shape not supported',
    body: 'That photo is very wide or very tall (like a panorama). Choose an ordinary photo of yourself.',
  },
});
