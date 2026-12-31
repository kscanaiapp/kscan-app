/**
 * Real VTO provider adapter — AILabTools "Try On Clothes Pro", reached via
 * the already-provisioned RapidAPI account (`RAPIDAPI_KEY`, the same secret
 * `nike-shoe-details` and `kickscrew-sneaker-description` already use).
 *
 * PROVIDER STATE: ACTIVE AND BILLING. CORRECTED 2026-09-02 (VTO deep audit).
 *
 * This comment used to read "ACCOUNT NOT SUBSCRIBED", citing a
 * `403 {"message":"You are not subscribed to this API."}` probe. That was true
 * for part of one afternoon and went stale the same day: a re-check found the
 * subscription ACTIVE, and a full real submit -> async task -> poll -> result
 * round trip was run live against this listing, with real usage billed and the
 * result served from `ailab-outputs.oss-accelerate.aliyuncs.com`. See
 * docs/vto-provider-benchmark.md §3, which was rewritten at the time -- this
 * file and providers/index.ts were not, and kept asserting the opposite.
 *
 * Why the correction matters more than tidiness: staging's
 * `app_config.vto_generation` is `enabled: true` with
 * `provider: 'ailabtools_tryon_clothes_pro'` RIGHT NOW. An engineer reading the
 * old comment would conclude this path cannot possibly spend money. It can, and
 * the first real client call will.
 *
 * Contract, empirically verified live (2026-08-30, staging, synthetic
 * non-personal test images) against `try-on-clothes-pro.p.rapidapi.com`:
 *   POST /portrait/editing/try-on-clothes-pro  (multipart/form-data)
 *     task_type=async, person_image (file), top_garment (file, REQUIRED),
 *     bottom_garment (file, optional), resolution, restore_face
 *   -> { error_code, task_type: 'async', task_id }
 *   GET  /api/rapidapi/query-async-task-result?task_id=...
 *   -> { error_code, task_status: 0|1|2, output: { image_url }, usage }
 *
 * POLL PATH CORRECTED 2026-08-30: the path above (`/api/rapidapi/...`) is
 * this RapidAPI listing's OWN path, discovered from its playground UI --
 * NOT `/common/query-async-task-result`, the path AILabTools' direct
 * (non-RapidAPI) API documentation uses. That mismatch is exactly why the
 * original version of this adapter never got a real end-to-end proof: the
 * submit call succeeded (real task_id) but every poll 404'd against a path
 * this listing simply doesn't expose. A live submit+poll+result round trip
 * now succeeds; see docs/vto-provider-benchmark.md for the transcript.
 *
 * ONE-PIECE / DRESS MAPPING (corrected 2026-08-30 after re-reading the
 * documented contract, confirmed verbatim and identically across two
 * independent doc pages): "If lower body clothing is not needed (e.g., when
 * the upper body garment is a dress), this value should be left empty."
 * `top_garment` is the documented, supported slot for a one-piece garment --
 * `bottom_garment` is simply omitted. So `full_body` IS servable: it is
 * submitted exactly like `top` (garment -> `top_garment`, no
 * `bottom_garment`). Only `bottom` remains unservable, because
 * `top_garment` is REQUIRED and there is no way to submit a bottom alone --
 * see `unsupportedSlotReason`.
 *
 * A prior version of this adapter (and of docs/vto-provider-benchmark.md)
 * incorrectly refused `full_body` outright, on an initial reading of the
 * docs that missed this note. That was wrong; both were corrected together.
 */

import {
  ALLOWED_MEDIA_CONTENT_TYPES,
  assertSafeRemoteMediaUrl,
} from '../../_shared/net/safeRemoteMedia.ts';
import {
  VTO_RETRY_AFTER_MAX_SECONDS,
  VTO_RETRY_AFTER_MIN_SECONDS,
} from '../vtoContract.ts';
import type {
  VtoProvider,
  VtoProviderInput,
  VtoProviderMedia,
  VtoProviderOutcome,
} from '../vtoContract.ts';
import { hasRemoteGarmentImageContainer } from './remoteGarmentIntegrity.ts';
import { publicMediaFetch } from '../../_shared/net/publicMediaFetch.ts';

export const AILABTOOLS_PROVIDER_ID = 'ailabtools_tryon_clothes_pro';

/**
 * VTO Evolution 2.0 -- what this listing can do with more than one garment.
 *
 * pairedTopBottom: TRUE. Both the RapidAPI listing contract recorded above
 *   (top_garment required, bottom_garment optional) and the vendor's direct API
 *   docs ("Provide both to replace both upper- and lower-body clothing")
 *   describe ONE request carrying both. Billing for a paired request is NOT
 *   yet observed: the docs price per successful request, but one provider
 *   request is not assumed to be one billed unit -- `usage.image_count` is
 *   logged per generation precisely so the paid certification matrix can
 *   measure it (docs/vto-evolution-2/provider-capability.md).
 *
 * bottomOnly: FALSE. The vendor's direct API schema now admits a bottom-only
 *   request, but this adapter talks to the RapidAPI listing, whose recorded
 *   contract requires top_garment, and that listing's current contract could
 *   not be confirmed. Direct-API behaviour is not assumed to apply. Flip only
 *   with listing evidence -- never by submitting a fabricated top.
 */
export const AILABTOOLS_OUTFIT_CAPABILITY = Object.freeze({
  pairedTopBottom: true,
  bottomOnly: false,
});

interface SubmitFetcher {
  (url: string, init: RequestInit): Promise<Response>;
}

const RAPIDAPI_HOST = 'try-on-clothes-pro.p.rapidapi.com';
const SUBMIT_URL = `https://${RAPIDAPI_HOST}/portrait/editing/try-on-clothes-pro`;
const POLL_URL = `https://${RAPIDAPI_HOST}/api/rapidapi/query-async-task-result`;

/** Bounded: this is a 4096x4096px-capped, 5MB-capped upstream contract; a
 *  garment fetch far past that is either wrong data or an attempt to make
 *  this server fetch something unreasonable. */
const GARMENT_FETCH_MAX_BYTES = 8 * 1024 * 1024;
const GARMENT_FETCH_TIMEOUT_MS = 8_000;
const RESULT_FETCH_TIMEOUT_MS = 15_000;

/** Poll cadence. The vendor documents no SLA; this is a conservative budget
 *  bounded well inside the orchestrator's own 45s generation ceiling. */
const POLL_INTERVAL_MS = 2_000;
const POLL_MAX_ATTEMPTS = 18; // ~36s of polling after submit

function dataUriToBlob(dataUri: string): { blob: Blob; mediaType: string } | null {
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUri);
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { blob: new Blob([bytes], { type: match[1] }), mediaType: match[1] };
  } catch {
    return null;
  }
}

/**
 * VTO-SSRF-001 / VTO-SSRF-002 — the ONLY way this adapter fetches remote bytes.
 *
 * DEFECT THIS REPLACES. The previous helper called `fetchImpl(url, {signal})`
 * with no `redirect` option, so the runtime followed redirects transparently.
 * Both of its call sites were therefore SSRF primitives:
 *
 *   - the GARMENT url is caller-supplied. vtoHandler validates it once with
 *     assertSafeRemoteMediaUrl, but that check sees only the FIRST hop. A
 *     public host that 302s to `http://169.254.169.254/…` (or any RFC1918
 *     address) was followed, and the bytes were then uploaded to a paid third
 *     party as `top_garment`. Proven by the regression test in
 *     aiLabToolsProvider.test.ts.
 *   - the RESULT url comes from the provider's own JSON, which this adapter is
 *     not entitled to trust either (spec §29): a provider success is not a
 *     licence to fetch whatever host it names.
 *
 * `resolveSafeRemoteMedia` in _shared/net already implements per-hop
 * revalidation and had four passing tests -- and zero production callers. This
 * follows the same rule at the point bytes are actually read, so one function
 * closes both call sites:
 *
 *   1. every hop, including the first, must satisfy assertSafeRemoteMediaUrl;
 *   2. redirects are followed MANUALLY and bounded;
 *   3. the declared content type must be an image type we accept -- an HTML
 *      error page is not a garment and must not be posted as one;
 *   4. the body is read through a bounded reader, so a response that declares
 *      no content-length cannot be streamed past the cap into memory.
 */
const MAX_MEDIA_REDIRECTS = 3;

async function readBodyCapped(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; reason: string }> {
  const body = response.body;
  if (!body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) return { ok: false, reason: 'too_large' };
    return { ok: true, bytes: new Uint8Array(buf) as Uint8Array<ArrayBuffer> };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      // Stop reading the moment the cap is passed: a chunked response that
      // declares no length must not be buffered in full before it is judged.
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* already closed */ }
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'fetch_error' };
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out as Uint8Array<ArrayBuffer> };
}

async function fetchWithTimeoutAndCap(
  url: string,
  timeoutMs: number,
  maxBytes: number,
  outerSignal: AbortSignal,
  fetchImpl: SubmitFetcher,
): Promise<{ ok: true; bytes: Uint8Array<ArrayBuffer>; mediaType: string } | { ok: false; reason: string }> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const first = assertSafeRemoteMediaUrl(url);
    if (!first.ok) return { ok: false, reason: `unsafe_${first.reason}` };
    let current = first.url;

    for (let hop = 0; hop <= MAX_MEDIA_REDIRECTS; hop += 1) {
      let response: Response;
      try {
        response = await fetchImpl(current, {
          // Manual, so a redirect target is revalidated here rather than
          // followed blindly by the runtime.
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        return { ok: false, reason: aborted ? 'timeout' : 'fetch_error' };
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return { ok: false, reason: 'redirect_without_location' };
        let next: string;
        try {
          next = new URL(location, current).toString();
        } catch {
          return { ok: false, reason: 'unsafe_not_a_url' };
        }
        const checked = assertSafeRemoteMediaUrl(next);
        // A redirect that escapes to a prohibited host is REJECTED, not followed.
        if (!checked.ok) return { ok: false, reason: `unsafe_${checked.reason}` };
        current = checked.url;
        continue;
      }

      if (!response.ok) return { ok: false, reason: `http_${response.status}` };

      const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
        || '';
      if (!(ALLOWED_MEDIA_CONTENT_TYPES as readonly string[]).includes(mediaType)) {
        return { ok: false, reason: 'content_type_not_allowed' };
      }
      const contentLength = response.headers.get('content-length');
      if (contentLength && Number(contentLength) > maxBytes) {
        return { ok: false, reason: 'too_large' };
      }
      const read = await readBodyCapped(response, maxBytes);
      if (!read.ok) return { ok: false, reason: read.reason };
      return { ok: true, bytes: read.bytes, mediaType };
    }

    return { ok: false, reason: 'too_many_redirects' };
  } finally {
    clearTimeout(timer);
    outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Maps a slot this adapter cannot serve into a K Scan failure reason.
 *
 * `top` and `full_body` are both submitted through `top_garment` -- the
 * documented mechanism for a one-piece garment is exactly "use top_garment,
 * leave bottom_garment empty" (see the module doc comment). Only `bottom` is
 * genuinely unservable: `top_garment` is REQUIRED, so there is no way to
 * submit a bottom-only garment without also supplying an unrelated top image
 * the caller never chose.
 */
export function unsupportedSlotReason(slot: VtoProviderInput['slot']): string | null {
  if (slot === 'top' || slot === 'full_body') return null;
  return 'this provider requires a top_garment image and has no bottom-only path';
}


export interface AiLabToolsAdapterOptions {
  apiKey: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: SubmitFetcher;
  pollIntervalMs?: number;
  pollMaxAttempts?: number;
}

/** Parse either Retry-After delta-seconds or HTTP-date; discard unusable bounds. */
export function parseRetryAfterSeconds(
  raw: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;

  let seconds: number;
  if (/^\d+$/.test(value)) {
    if (value.length > 10) return null;
    seconds = Number(value);
  } else {
    const at = Date.parse(value);
    if (!Number.isFinite(at)) return null;
    seconds = Math.ceil((at - nowMs) / 1000);
  }
  if (!Number.isFinite(seconds)) return null;
  if (seconds < VTO_RETRY_AFTER_MIN_SECONDS || seconds > VTO_RETRY_AFTER_MAX_SECONDS) return null;
  return seconds;
}

/**
 * VTO-QUOTA-003. `billable` on the gateway refusals below is not a guess.
 *
 * 401/403 is RapidAPI's own auth/subscription refusal -- the empirical probe
 * that produced "You are not subscribed to this API." never created a task.
 * 429 is the gateway's rate limiter, and 5xx is an upstream outage. In none of
 * those does an AILabTools generation exist, so none of them may cost the user
 * an attempt. A 4xx that is NOT one of those means the vendor looked at the
 * request and rejected it, which is left billable.
 */
function mapSubmitFailure(
  httpStatus: number,
  body: unknown,
  headers?: Headers,
  nowMs?: number,
): VtoProviderOutcome & { ok: false } {
  if (httpStatus === 401 || httpStatus === 403) {
    return {
      ok: false, failure: 'provider_unavailable', detail: `submit_http_${httpStatus}`, billable: false,
    };
  }
  if (httpStatus === 429) {
    return {
      ok: false,
      failure: 'rate_limited',
      detail: 'submit_http_429',
      // Rate limiting can occur at an upstream hop after a submission was
      // forwarded. A 429 alone does not prove absence of a provider task.
      billable: true,
      retryAfterSeconds: parseRetryAfterSeconds(headers?.get('retry-after'), nowMs) ?? undefined,
    };
  }
  if (httpStatus >= 500) {
    return {
      ok: false, failure: 'provider_unavailable', detail: `submit_http_${httpStatus}_acceptance_unknown`, billable: true,
    };
  }
  const message =
    typeof (body as Record<string, unknown> | null)?.error_msg === 'string'
      ? ((body as Record<string, unknown>).error_msg as string)
      : typeof (body as Record<string, unknown> | null)?.message === 'string'
        ? ((body as Record<string, unknown>).message as string)
        : '';
  if (/moderat|nsfw|explicit|inappropriate/i.test(message)) {
    return { ok: false, failure: 'provider_moderation', detail: 'submit_rejected_moderation' };
  }
  return { ok: false, failure: 'provider_rejected_input', detail: `submit_http_${httpStatus}` };
}

/**
 * One garment -> one Blob, by exactly one of two routes: an inline JPEG the
 * orchestrator already validated (decoded, never fetched, never given a URL),
 * or a remote image through the guarded fetch with its container check. Used
 * for the primary garment and, for a paired outfit, the lower garment, so both
 * get identical SSRF, size and integrity protection.
 */
async function acquireGarmentBlob(
  garmentImageUrl: string,
  garmentDataUri: string | undefined,
  signal: AbortSignal,
  mediaFetch: SubmitFetcher,
  detailPrefix: string,
): Promise<{ ok: true; blob: Blob } | (VtoProviderOutcome & { ok: false })> {
  if (typeof garmentDataUri === 'string') {
    const inline = dataUriToBlob(garmentDataUri);
    if (!inline) {
      return {
        ok: false, failure: 'invalid_garment_input', detail: `${detailPrefix}data_uri_undecodable`, billable: false,
      };
    }
    return { ok: true, blob: inline.blob };
  }
  const garment = await fetchWithTimeoutAndCap(
    garmentImageUrl,
    GARMENT_FETCH_TIMEOUT_MS,
    GARMENT_FETCH_MAX_BYTES,
    signal,
    mediaFetch,
  );
  if (!garment.ok) {
    // The garment never resolved, so the submit was never sent.
    return {
      ok: false, failure: 'invalid_garment_input', detail: `${detailPrefix}fetch_${garment.reason}`, billable: false,
    };
  }
  if (!hasRemoteGarmentImageContainer(garment.bytes, garment.mediaType)) {
    // A lying image header/empty/truncated body must not buy a task or
    // consume an attempt. Inline media retains its separate validation.
    return {
      ok: false, failure: 'invalid_garment_input',
      detail: `${detailPrefix}media_invalid_container`, billable: false,
    };
  }
  return { ok: true, blob: new Blob([garment.bytes], { type: garment.mediaType }) };
}

export function createAiLabToolsProvider(options: AiLabToolsAdapterOptions): VtoProvider {
  const doFetch: SubmitFetcher = options.fetchImpl ?? fetch;
  // Production remote images use address-checked socket lookup. Injectable
  // fixture transport remains local to server-side tests, never request data.
  const mediaFetch: SubmitFetcher = options.fetchImpl ?? publicMediaFetch;
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const pollMaxAttempts = options.pollMaxAttempts ?? POLL_MAX_ATTEMPTS;

  return {
    id: AILABTOOLS_PROVIDER_ID,
    outfitCapability: AILABTOOLS_OUTFIT_CAPABILITY,
    // VTO-003/004: strictly a poll of a recorded task. No POST is reachable.
    async recover(taskId: string, { signal }: { signal: AbortSignal }): Promise<VtoProviderOutcome> {
      if (!/^[A-Za-z0-9_.:-]{1,256}$/.test(taskId)) return {
        ok: false, failure: 'generation_failed', detail: 'invalid_task_receipt', billable: true,
      };
      let response: Response;
      try {
        response = await doFetch(`${POLL_URL}?task_id=${encodeURIComponent(taskId)}`, {
          method: 'GET',
          headers: { 'x-rapidapi-host': RAPIDAPI_HOST, 'x-rapidapi-key': options.apiKey },
          signal,
        });
      } catch {
        return { ok: false, failure: 'network_failure', detail: 'receipt_poll_unavailable', billable: true };
      }
      const body = await response.json().catch(() => null) as Record<string, unknown> | null;
      const errorCode = body?.error_code;
      // A failed GET is not a rejected submission. Only a documented processing
      // verdict may close an accepted attempt. Unknown errors consume the
      // existing bounded recovery budget and then go to operator review.
      const unknown = { ok: false, failure: 'provider_unavailable',
        detail: 'receipt_poll_unverified', billable: true } as const;
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          ('task_id' in body && body.task_id !== taskId)) return unknown;
      if (response.status === 413 && errorCode === 413 &&
          body.error_code_str === 'FILE_SIZE_EXCEEDS_LIMIT' && body.task_status !== 2) {
        return { ok: false, failure: 'provider_rejected_input',
          detail: 'receipt_file_size_exceeded', billable: true };
      }
      if (!response.ok || (errorCode !== undefined && errorCode !== 0)) return unknown;
      if (body?.task_status !== 2) return {
        ok: false, failure: 'provider_busy',
        detail: 'accepted_task_still_processing', billable: true,
      };
      const imageUrl = (body?.output as Record<string, unknown> | undefined)?.image_url;
      if (typeof imageUrl !== 'string' || !imageUrl) return {
        ok: false, failure: 'invalid_output', detail: 'receipt_missing_image_url', billable: true,
      };
      const usage = body?.usage as Record<string, unknown> | undefined;
      const billedUnits = typeof usage?.image_count === 'number' ? usage.image_count : null;
      return await fetchResultAsMedia(imageUrl, signal, mediaFetch, billedUnits);
    },
    async generate(input: VtoProviderInput,
      { signal, onTaskAccepted }: {
        signal: AbortSignal; onTaskAccepted?: (taskId: string) => Promise<boolean>;
      }): Promise<VtoProviderOutcome> {
      const unsupported = unsupportedSlotReason(input.slot);
      if (unsupported) {
        // Refused before any network call: nothing was bought.
        return { ok: false, failure: 'unsupported_category', detail: unsupported, billable: false };
      }

      const person = dataUriToBlob(input.personDataUri);
      if (!person) {
        return {
          ok: false, failure: 'invalid_person_input', detail: 'person_data_uri_undecodable', billable: false,
        };
      }

      // A lower garment is only ever paired with an upper one: a dress already
      // occupies both, and a bottom-only request is not a capability this
      // listing has. Refused before any network call, so nothing is bought.
      if (input.bottomGarment && input.slot !== 'top') {
        return {
          ok: false, failure: 'unsupported_category',
          detail: 'bottom_garment_requires_top_slot', billable: false,
        };
      }

      // The garment reaches the same multipart field by one of two routes. An
      // INLINE garment (the orchestrator already validated it) is decoded
      // straight into the Blob -- it is never given a URL, so nothing is
      // fetched and nothing becomes fetchable. Every other garment is a remote
      // image and goes through the one guarded fetch, unchanged.
      // (Detail codes keep their historical `garment_` prefix.)
      const primary = await acquireGarmentBlob(
        input.garmentImageUrl, input.garmentDataUri, signal, mediaFetch, 'garment_',
      );
      if (!primary.ok) return primary;
      const garmentBlob = primary.blob;

      let bottomBlob: Blob | null = null;
      if (input.bottomGarment) {
        const bottom = await acquireGarmentBlob(
          input.bottomGarment.garmentImageUrl, input.bottomGarment.garmentDataUri,
          signal, mediaFetch, 'bottom_garment_',
        );
        if (!bottom.ok) return bottom;
        bottomBlob = bottom.blob;
      }

      const form = new FormData();
      form.set('task_type', 'async');
      form.set('person_image', person.blob, 'person.jpg');
      form.set('top_garment', garmentBlob, 'garment.jpg');
      // Paired outfit: ONE request, both garments. Never a second submit.
      if (bottomBlob) form.set('bottom_garment', bottomBlob, 'bottom_garment.jpg');

      let submitResponse: Response;
      try {
        submitResponse = await doFetch(SUBMIT_URL, {
          method: 'POST',
          headers: { 'x-rapidapi-host': RAPIDAPI_HOST, 'x-rapidapi-key': options.apiKey },
          body: form,
          signal,
        });
      } catch (err) {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        // Submit transport failure leaves provider acceptance unknown. This is potentially billable.
        return {
          ok: false,
          failure: aborted ? 'cancelled' : 'network_failure',
          detail: aborted ? 'submit_aborted_outcome_unknown' : 'submit_fetch_threw_outcome_unknown',
          billable: true,
        };
      }

      const submitBody = await submitResponse.json().catch(() => null);
      if (!submitResponse.ok) {
        return mapSubmitFailure(submitResponse.status, submitBody, submitResponse.headers);
      }
      const errorCode = (submitBody as Record<string, unknown> | null)?.error_code;
      if (typeof errorCode === 'number' && errorCode !== 0) {
        return mapSubmitFailure(submitResponse.status, submitBody, submitResponse.headers);
      }
      const taskId = (submitBody as Record<string, unknown> | null)?.task_id;
      if (typeof taskId !== 'string' || !taskId) {
        // A successful HTTP submit without a readable receipt may already
        // have bought a task. Keep the reservation uncertain, as for a lost response.
        return {
          ok: false, failure: 'generation_failed',
          detail: 'submit_missing_task_id', billable: true,
        };
      }

      // The provider accepted a task. Commit its identity before polling so
      // a crash, timeout or failed settlement never causes a blind resubmit.
      if (onTaskAccepted) {
        let durable = false;
        try { durable = await onTaskAccepted(taskId); } catch { durable = false; }
        if (!durable) return {
          ok: false, failure: 'generation_failed',
          detail: 'accepted_task_record_unavailable', billable: true,
        };
      }
      for (let attempt = 0; attempt < pollMaxAttempts; attempt++) {
        if (signal.aborted) return { ok: false, failure: 'cancelled', detail: 'poll_aborted' };
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, pollIntervalMs);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }).catch(() => {});
        if (signal.aborted) return { ok: false, failure: 'cancelled', detail: 'poll_aborted' };

        let pollResponse: Response;
        try {
          pollResponse = await doFetch(`${POLL_URL}?task_id=${encodeURIComponent(taskId)}`, {
            method: 'GET',
            headers: { 'x-rapidapi-host': RAPIDAPI_HOST, 'x-rapidapi-key': options.apiKey },
            signal,
          });
        } catch (err) {
          const aborted = err instanceof DOMException && err.name === 'AbortError';
          if (aborted) return { ok: false, failure: 'cancelled', detail: 'poll_aborted' };
          continue; // one transient poll failure is not fatal; keep polling within the budget
        }

        const pollBody = await pollResponse.json().catch(() => null);
        const pollErrorCode = (pollBody as Record<string, unknown> | null)?.error_code;
        // The gateway can throttle a poll before AILabTools supplies an error
        // body. Surface its retry guidance and keep the accepted task recoverable.
        if (pollResponse.status === 429) {
          return {
            ...mapSubmitFailure(429, pollBody, pollResponse.headers), detail: 'poll_http_429',
          };
        }
        // A non-2xx poll response with a parseable error_code is a REAL,
        // terminal AILabTools processing error (proven live 2026-08-30: a
        // 413 FILE_SIZE_EXCEEDS_LIMIT during processing) -- it must fail
        // immediately, not be treated as transient. Only a non-2xx response
        // with NO error body at all (an unexpected gateway hiccup) is worth
        // retrying within the poll budget.
        if (!pollResponse.ok) {
          if (pollBody && typeof pollErrorCode === 'number' && pollErrorCode !== 0) {
            return { ...mapSubmitFailure(pollResponse.status, pollBody, pollResponse.headers), billable: true };
          }
          continue;
        }
        if (typeof pollErrorCode === 'number' && pollErrorCode !== 0) {
          return { ...mapSubmitFailure(pollResponse.status, pollBody, pollResponse.headers), billable: true };
        }

        const taskStatus = (pollBody as Record<string, unknown> | null)?.task_status;
        if (taskStatus === 2) {
          const output = (pollBody as Record<string, unknown> | null)?.output as
            | Record<string, unknown>
            | undefined;
          const imageUrl = output?.image_url;
          if (typeof imageUrl !== 'string' || !imageUrl) {
            return { ok: false, failure: 'invalid_output', detail: 'poll_missing_image_url' };
          }
          const usage = (pollBody as Record<string, unknown> | null)?.usage as
            | Record<string, unknown>
            | undefined;
          const billedUnits = typeof usage?.image_count === 'number' ? usage.image_count : null;
          const media = await fetchResultAsMedia(imageUrl, signal, mediaFetch, billedUnits);
          return media;
        }
        // 0 (queued) / 1 (processing) / anything else: keep polling.
      }

      return { ok: false, failure: 'provider_timeout', detail: 'poll_budget_exhausted' };
    },
  };
}

async function fetchResultAsMedia(
  imageUrl: string,
  signal: AbortSignal,
  fetchImpl: SubmitFetcher,
  billedUnits: number | null,
): Promise<VtoProviderOutcome> {
  const fetched = await fetchWithTimeoutAndCap(imageUrl, RESULT_FETCH_TIMEOUT_MS, 8 * 1024 * 1024, signal, fetchImpl);
  if (!fetched.ok) {
    return { ok: false, failure: 'invalid_output', detail: `result_fetch_${fetched.reason}` };
  }
  const media: VtoProviderMedia = {
    dataUri: `data:${fetched.mediaType};base64,${bytesToBase64(fetched.bytes)}`,
    mediaType: fetched.mediaType,
    width: null,
    height: null,
    billedUnits,
  };
  return { ok: true, media };
}
