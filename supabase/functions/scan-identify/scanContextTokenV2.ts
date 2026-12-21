/**
 * Scanner Contextual Intelligence V2 — signed scan-context reference.
 *
 * Intelligence L/M: "scan once, refine repeatedly" without a new database.
 *
 * The existing commerce_only route (MODE B) already re-runs commerce from
 * structured evidence without an image or a model call, but it accepts that
 * evidence from the client verbatim. For refinement V2 needs the server to know
 * that the attributes being preserved are the ones ITS recognition established,
 * for THIS actor, recently. A server-signed, expiring token provides that with
 * no persistence and no raw media:
 *
 *   payload  { v, act, sid, cid, iat, exp, mode, idn }
 *            act = SHA-256 digest of the verified user id (never the raw id)
 *            idn = bounded, sanitized identification subset (no image, no URL,
 *                  no brand unless the brand was established from evidence)
 *   token    base64url(payload) "." base64url(HMAC-SHA256(key, payload))
 *
 * The HMAC key is HKDF-derived from the function's EXISTING service-role
 * secret with a purpose-specific salt/info, so no new hosted secret is needed
 * (Staging is at its secret cap). The key never leaves the function and the
 * derived key cannot be used for anything else. If the secret is absent the
 * token is simply not issued and refinement fails closed.
 *
 * Verification is total and constant-shape: malformed, oversized, tampered,
 * expired, future-dated, other-actor and wrong-version tokens are all rejected
 * with a closed reason code. A token never becomes permanently trusted: it
 * expires, it is bound to one actor, and every use still requires that actor's
 * valid JWT, an active account and the durable commerce_only quota.
 */
import { V2_LIMITS } from './contextualIntelligenceV2Config.ts';

export const CONTEXT_TOKEN_VERSION = 1 as const;
const HKDF_SALT = 'kscan.scanner.contextual-intelligence.v2';
const HKDF_INFO = 'scanner_contextual_intelligence_v2:context_token:hmac-sha256';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type ContextTokenPayload = {
  v: typeof CONTEXT_TOKEN_VERSION;
  /** sha256(userId) hex, first 32 chars. */
  act: string;
  /** Scan reference (server-minted scan id), bounded. */
  sid: string;
  /** Selected candidate id, or null for a single-item scan. */
  cid: string | null;
  iat: number;
  exp: number;
  mode: 'image' | 'text';
  /** Bounded identification subset (see `toContextIdentification`). */
  idn: Record<string, unknown>;
};

export type ContextTokenRejection =
  | 'missing_token'
  | 'malformed_token'
  | 'oversized_token'
  | 'signing_unavailable'
  | 'bad_signature'
  | 'unsupported_version'
  | 'expired_context'
  | 'future_context'
  | 'actor_mismatch'
  | 'invalid_context';

export type ContextTokenVerification =
  | { ok: true; payload: ContextTokenPayload }
  | { ok: false; reason: ContextTokenRejection };

type KeyEnvGet = (key: string) => string | undefined;

const defaultEnvGet: KeyEnvGet = (key) => {
  try {
    return Deno.env.get(key);
  } catch {
    return undefined;
  }
};

/** Cache per secret value so a rotated secret produces a new key. */
let cachedKey: { material: string; key: CryptoKey } | null = null;

export async function deriveContextSigningKey(envGet: KeyEnvGet = defaultEnvGet): Promise<CryptoKey | null> {
  const material = envGet('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!material || material.length < 16) return null;
  if (cachedKey && cachedKey.material === material) return cachedKey.key;
  const ikm = await crypto.subtle.importKey('raw', encoder.encode(material), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(HKDF_SALT), info: encoder.encode(HKDF_INFO) },
    ikm,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
  cachedKey = { material, key };
  return key;
}

/** Test seam: forget the cached key. */
export function _resetContextSigningKeyCache(): void {
  cachedKey = null;
}

export async function actorDigest(userId: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`kscan-actor:${userId}`)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function signContextToken(
  payload: ContextTokenPayload,
  key: CryptoKey,
): Promise<string | null> {
  const body = b64urlEncode(encoder.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  const token = `${body}.${b64urlEncode(sig)}`;
  return token.length <= V2_LIMITS.maxContextTokenBytes ? token : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export async function verifyContextToken(
  token: unknown,
  input: { userId: string; nowMs: number; key: CryptoKey | null },
): Promise<ContextTokenVerification> {
  if (typeof token !== 'string' || !token) return { ok: false, reason: 'missing_token' };
  if (token.length > V2_LIMITS.maxContextTokenBytes) return { ok: false, reason: 'oversized_token' };
  if (!input.key) return { ok: false, reason: 'signing_unavailable' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed_token' };
  const [body, sigText] = parts;
  const sig = b64urlDecode(sigText);
  if (!sig || sig.length !== 32 || !b64urlDecode(body)) return { ok: false, reason: 'malformed_token' };
  // crypto.subtle.verify is constant-time over the MAC.
  const valid = await crypto.subtle.verify('HMAC', input.key, sig, encoder.encode(body));
  if (!valid) return { ok: false, reason: 'bad_signature' };
  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(b64urlDecode(body)!));
  } catch {
    return { ok: false, reason: 'malformed_token' };
  }
  if (!isRecord(payload)) return { ok: false, reason: 'invalid_context' };
  if (payload.v !== CONTEXT_TOKEN_VERSION) return { ok: false, reason: 'unsupported_version' };
  const { act, sid, cid, iat, exp, mode, idn } = payload;
  if (
    typeof act !== 'string' || typeof sid !== 'string' || sid.length > 80 ||
    !(cid === null || (typeof cid === 'string' && cid.length <= 80)) ||
    typeof iat !== 'number' || typeof exp !== 'number' || !Number.isFinite(iat) || !Number.isFinite(exp) ||
    (mode !== 'image' && mode !== 'text') || !isRecord(idn) || exp - iat > V2_LIMITS.contextTokenTtlMs
  ) {
    return { ok: false, reason: 'invalid_context' };
  }
  if (iat > input.nowMs + V2_LIMITS.contextTokenClockSkewMs) return { ok: false, reason: 'future_context' };
  if (exp <= input.nowMs) return { ok: false, reason: 'expired_context' };
  if (act !== await actorDigest(input.userId)) return { ok: false, reason: 'actor_mismatch' };
  return { ok: true, payload: payload as ContextTokenPayload };
}
