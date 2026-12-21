/**
 * Client-side read of the VTO remote control row.
 *
 * UX ONLY. This decides whether the app renders a Try It On affordance; it
 * decides nothing about whether a generation may happen. The server re-reads
 * the same `app_config` row with the service role and refuses anything it
 * disagrees with, so a stale or tampered client can at worst show a button
 * that then fails closed with `feature_disabled`.
 *
 * DELIBERATELY NOT CACHED. featureFreeze.ts caches its config so the app is
 * usable offline, and that is right for a freeze switch: the cached answer is
 * the conservative one. Here the cached answer would be the permissive one --
 * a kill switch that keeps showing the feature for as long as a device holds
 * a stale "enabled" is not a kill switch. An unreadable config is disabled.
 */

import { supabase } from '../supabaseClient';
import { VTO_CONFIG_KEY } from '../../constants/featureFlags';
import { DEFAULT_VTO_SUPPORTED_CATEGORIES } from './vtoEligibility';
import { DEFAULT_LIVE_VTO_SUPPORTED_CATEGORIES } from './vtoLiveGarment';

const FETCH_TIMEOUT_MS = 2500;

export interface VtoRemoteConfig {
  enabled: boolean;
  supportedCategories: readonly string[];
  /**
   * LIVE VTO operator switch, read from the SAME app_config row rather than a
   * new control provider (P3-C Section 13: do not introduce one solely for
   * this lane). Additive and independent: `enabled` continues to govern the
   * generative surface exactly as before, and neither value can turn the
   * other on or off.
   *
   * Absent, malformed, or non-boolean all read as FALSE. A row written before
   * this field existed -- which is every row in every environment today --
   * therefore leaves Live off, which is the intended launch posture.
   */
  liveEnabled: boolean;
  /** Categories Live may render, narrowable by config. Never widened past what
   *  the native runtime implements -- see services/vto/vtoLiveGarment.ts. */
  liveSupportedCategories: readonly string[];
  /**
   * PROMOTION dimmer, read from the same row. It governs awareness only -- the
   * Home introduction, the first-use tip and the K+ benefit line -- and never
   * whether a try-on may happen: `enabled` keeps that job, and the Try It On
   * control on an eligible item is not promotion.
   *
   * It exists so an operator can quieten promotion while generation stays
   * healthy. It can only REDUCE: it is true unless the row carries
   * `awareness: { enabled: false }`, so every row written before this field
   * existed behaves exactly as it did, and it is false whenever `enabled` is.
   */
  awarenessEnabled: boolean;
  /**
   * VTO Evolution 2.0 -- OUTFIT operator switch, read from a nested `outfit`
   * object in the same row (exactly as `live` is). Absent, malformed or
   * non-true all read as FALSE, so every row in every environment today leaves
   * outfits off. It can never turn generation itself on: it is false whenever
   * `enabled` is. Optional on the type so every existing literal stays valid.
   */
  integratedIntelligenceV1?: boolean;
  outfitEnabled?: boolean;
  /** Canonical categories the server will accept in an outfit's lower slot. */
  outfitBottomCategories?: readonly string[];
  /**
   * VTO Evolution 2.1 experiences, read from `outfit.experiences` in the same
   * row. Each is an independent operator switch that can only be true while
   * outfits are on (and outfits only while VTO is on): an experience never
   * widens what can be generated, it only decides whether a surface is shown.
   * The server ignores these keys; every generation still passes its own
   * gates. Absent, malformed or non-true all read as FALSE.
   */
  experiences?: VtoExperienceControls;
  /**
   * VTO 2.1 Phase B -- client-only pre-generation photo FRAME checks
   * (services/vto/vtoPhotoQuality.ts), read from a top-level
   * `photoQuality.enabled` in the same row. Default OFF; true only while VTO
   * itself is on. The server ignores this key.
   */
  photoQualityChecks?: boolean;
}

export interface VtoExperienceControls {
  /** Recreate a look from an inspiration photo (Outfit Transfer). */
  outfitTransfer: boolean;
  /** Replace one piece of a look, with an explicit before/after decision. */
  garmentReplacement: boolean;
  /** Up to three wardrobe looks around a potential purchase. */
  wardrobeGap: boolean;
  /** Elise styling that reads a finished look's METADATA (never its image). */
  resultAwareStyling: boolean;
}

export const DISABLED_VTO_EXPERIENCES: VtoExperienceControls = Object.freeze({
  outfitTransfer: false,
  garmentReplacement: false,
  wardrobeGap: false,
  resultAwareStyling: false,
});

function normalizeVtoExperiences(outfitEnabled: boolean, value: unknown): VtoExperienceControls {
  if (!outfitEnabled || !value || typeof value !== 'object' || Array.isArray(value)) return DISABLED_VTO_EXPERIENCES;
  const raw = value as Record<string, unknown>;
  return Object.freeze({
    outfitTransfer: raw.outfitTransfer === true,
    garmentReplacement: raw.garmentReplacement === true,
    wardrobeGap: raw.wardrobeGap === true,
    resultAwareStyling: raw.resultAwareStyling === true,
  });
}

/** Mirrors DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES on the server. */
export const DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES: readonly string[] = ['pants', 'skirt'];

export const DISABLED_VTO_REMOTE_CONFIG: VtoRemoteConfig = Object.freeze({
  enabled: false,
  supportedCategories: DEFAULT_VTO_SUPPORTED_CATEGORIES,
  liveEnabled: false,
  liveSupportedCategories: DEFAULT_LIVE_VTO_SUPPORTED_CATEGORIES,
  awarenessEnabled: false,
  outfitEnabled: false,
  outfitBottomCategories: DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
  experiences: DISABLED_VTO_EXPERIENCES,
  photoQualityChecks: false,
});

export function normalizeVtoRemoteConfig(payload: unknown): VtoRemoteConfig {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return DISABLED_VTO_REMOTE_CONFIG;
  }
  const raw = payload as Record<string, unknown>;
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    return DISABLED_VTO_REMOTE_CONFIG;
  }
  const categories = normalizeCategoryList(raw.supportedCategories, DEFAULT_VTO_SUPPORTED_CATEGORIES);

  // The Live block is read from a nested `live` object rather than sibling
  // keys, so an operator editing the generative row cannot enable Live by
  // accident, and so a row that predates Live parses to "off" rather than to
  // something ambiguous.
  const live =
    raw.live && typeof raw.live === 'object' && !Array.isArray(raw.live)
      ? (raw.live as Record<string, unknown>)
      : null;

  // Nested for the same reason `live` is: editing the generative switch cannot
  // touch it by accident. Only an explicit `false` dims; absent, malformed and
  // non-boolean all leave promotion following `enabled`.
  const awareness =
    raw.awareness && typeof raw.awareness === 'object' && !Array.isArray(raw.awareness)
      ? (raw.awareness as Record<string, unknown>)
      : null;

  const outfit =
    raw.outfit && typeof raw.outfit === 'object' && !Array.isArray(raw.outfit)
      ? (raw.outfit as Record<string, unknown>)
      : null;

  const outfitEnabled = raw.enabled === true && outfit?.enabled === true;

  const photoQuality =
    raw.photoQuality && typeof raw.photoQuality === 'object' && !Array.isArray(raw.photoQuality)
      ? (raw.photoQuality as Record<string, unknown>)
      : null;

  return {
    enabled: raw.enabled === true,
    ...(raw.enabled === true && raw.integratedIntelligenceV1 === true ? { integratedIntelligenceV1: true } : {}),
    outfitEnabled,
    experiences: normalizeVtoExperiences(outfitEnabled, outfit?.experiences),
    photoQualityChecks: raw.enabled === true && photoQuality?.enabled === true,
    outfitBottomCategories: normalizeCategoryList(
      outfit?.bottomCategories,
      DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
    ),
    awarenessEnabled: raw.enabled === true && awareness?.enabled !== false,
    supportedCategories: categories,
    liveEnabled: live?.enabled === true,
    liveSupportedCategories: normalizeCategoryList(
      live?.supportedCategories,
      DEFAULT_LIVE_VTO_SUPPORTED_CATEGORIES,
    ),
  };
}

/**
 * An allow-list is taken from config only when EVERY entry is a usable string:
 * a partially-malformed list falls back to the conservative default whole,
 * rather than silently shipping the subset that happened to parse.
 */
function normalizeCategoryList(
  value: unknown,
  fallback: readonly string[],
): readonly string[] {
  if (!Array.isArray(value)) return fallback;
  const entries = value.filter(
    (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
  );
  if (entries.length !== value.length) return fallback;
  return entries.map((entry) => entry.trim().toLowerCase());
}

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('VTO config fetch timed out')), timeoutMs);
    Promise.resolve(promise)
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

type ConfigRowReader = () => PromiseLike<{ data: { value?: unknown } | null; error: unknown }>;

const defaultReader: ConfigRowReader = () =>
  supabase
    .from('app_config')
    .select('value')
    .eq('key', VTO_CONFIG_KEY)
    .maybeSingle<{ value?: unknown }>();

export async function fetchVtoRemoteConfig(deps?: {
  read?: ConfigRowReader;
}): Promise<VtoRemoteConfig> {
  try {
    const read = deps?.read ?? defaultReader;
    const { data, error } = await withTimeout(read(), FETCH_TIMEOUT_MS);
    if (error) return DISABLED_VTO_REMOTE_CONFIG;
    return normalizeVtoRemoteConfig(data?.value);
  } catch {
    return DISABLED_VTO_REMOTE_CONFIG;
  }
}

/**
 * Short-lived in-memory memo, so a shelf of ten product cards asks once
 * instead of ten times.
 *
 * In memory only and deliberately brief: this is a kill switch, and a switch
 * whose "off" takes an app restart to arrive is not one. It is never written
 * to storage, so it cannot survive a relaunch.
 */
export const VTO_CONFIG_MEMO_TTL_MS = 60_000;

let memo: { value: VtoRemoteConfig; expiresAt: number } | null = null;
let inFlight: Promise<VtoRemoteConfig> | null = null;

export function resetVtoRemoteConfigCache(): void {
  memo = null;
  inFlight = null;
}

export async function getVtoRemoteConfig(deps?: {
  read?: ConfigRowReader;
  nowMs?: number;
}): Promise<VtoRemoteConfig> {
  const now = deps?.nowMs ?? Date.now();
  if (memo && memo.expiresAt > now) return memo.value;
  if (inFlight) return inFlight;

  inFlight = fetchVtoRemoteConfig(deps)
    .then((value) => {
      // A failed read is NOT memoized: retrying a disabled answer costs one
      // query, whereas caching it would hide a feature that is actually on.
      // `liveEnabled` counts here too -- a row that enables only Live is still
      // a successful read, and re-querying it every call would be a needless
      // request storm on a shelf of product cards.
      if (value.enabled || value.liveEnabled) {
        memo = { value, expiresAt: (deps?.nowMs ?? Date.now()) + VTO_CONFIG_MEMO_TTL_MS };
      }
      return value;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}
