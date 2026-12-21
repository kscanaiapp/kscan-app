/**
 * VTO remote feature control.
 *
 * Reuses the existing governed control surface -- the `app_config` key/value
 * table that already carries `mobile_feature_freeze` -- rather than inventing
 * a feature-flag platform or a VTO-specific table. One new row, one new RLS
 * read policy; see supabase/migrations/*_vto_feature_control.sql.
 *
 * FAILS CLOSED. A missing row, an unreadable table, a malformed value, or an
 * unexpected schemaVersion all resolve to disabled. Generation costs real
 * money and sends a user's photo to a third party: "we could not read the
 * switch" must never mean "proceed".
 *
 * AND FAILS CLOSED ON THE PROVIDER TOO. A config that is `enabled` but names
 * no usable provider resolves to NO provider, not to the development mock.
 * providers/index.ts already refuses to substitute the mock for an unknown
 * provider id, but that guard sits one layer below this file and cannot see a
 * default chosen here -- so a default of 'mock' here would have reintroduced
 * exactly the silent fallback it exists to prevent, and served placeholder art
 * to a real person as though it were a generation from their own photo. The
 * mock is reachable only when an operator names it explicitly.
 */

import { rest } from '../_shared/deletion/common.ts';

export const VTO_CONFIG_KEY = 'vto_generation';

/** Mirrors DEFAULT_VTO_SUPPORTED_CATEGORIES in services/vto/vtoEligibility.ts.
 *  Pinned by __tests__/vtoContractParity.test.js. */
export const DEFAULT_VTO_SUPPORTED_CATEGORIES: readonly string[] = [
  'top',
  'outerwear',
  'blazer',
  'dress',
];

/**
 * VTO Evolution 2.0 -- OUTFIT CONTROL. A sub-object of the same governed row
 * (`app_config.vto_generation.value.outfit`), so turning outfits on is an
 * operator data change with no migration and no new table.
 *
 * INDEPENDENT AND DEFAULT-OFF. Absent, malformed, or anything but a literal
 * `enabled: true` means outfit requests are refused with `feature_disabled`
 * while single-garment AI Photo keeps working exactly as before. The outfit
 * control can never turn VTO itself on: the parent `enabled` is checked first.
 *
 * `allowBottomOnly` is a SECOND, separate switch because bottom-only depends on
 * a provider contract that is not yet confirmed for the RapidAPI listing in
 * use. Even when true, a provider that does not declare `bottomOnly` refuses.
 */
/** Default canonical categories servable in the `bottom` slot of an outfit.
 *  Separate from `supportedCategories` on purpose: adding 'pants' there would
 *  make a single-garment bottom request eligible, which the provider cannot
 *  serve without a fabricated top. Defined here (not in vtoContract.ts) so this
 *  module keeps its single import -- __tests__/vtoContractParity.test.js loads
 *  it in isolation. */
export const DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES: readonly string[] = ['pants', 'skirt'];

export interface VtoOutfitFeatureConfig {
  enabled: boolean;
  bottomCategories: readonly string[];
  allowBottomOnly: boolean;
}

export const DISABLED_VTO_OUTFIT_CONFIG: VtoOutfitFeatureConfig = Object.freeze({
  enabled: false,
  bottomCategories: DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES,
  allowBottomOnly: false,
});

export function normalizeVtoOutfitConfig(value: unknown): VtoOutfitFeatureConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DISABLED_VTO_OUTFIT_CONFIG;
  const raw = value as Record<string, unknown>;
  if (raw.enabled !== true) return DISABLED_VTO_OUTFIT_CONFIG;
  let bottomCategories: readonly string[] = DEFAULT_VTO_OUTFIT_BOTTOM_CATEGORIES;
  if (raw.bottomCategories !== undefined) {
    if (!Array.isArray(raw.bottomCategories)) return DISABLED_VTO_OUTFIT_CONFIG;
    const cleaned = raw.bottomCategories
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      .map((entry) => entry.trim().toLowerCase());
    // A malformed allowlist disables outfits rather than widening them.
    if (cleaned.length !== raw.bottomCategories.length) return DISABLED_VTO_OUTFIT_CONFIG;
    bottomCategories = cleaned;
  }
  return {
    enabled: true,
    bottomCategories,
    allowBottomOnly: raw.allowBottomOnly === true,
  };
}

export interface VtoFeatureConfig {
  integratedIntelligenceV1?: boolean;
  enabled: boolean;
  provider: string;
  supportedCategories: readonly string[];
  /** Mock-only pacing knob, so an operator can slow or speed the development
   *  provider without a deploy. Ignored by real adapters. */
  mockLatencyMs: number | null;
  /** Mock-only default scenario. */
  mockScenario: string | null;
  /** Optional so every existing config literal and fixture stays valid;
   *  absent is read as DISABLED_VTO_OUTFIT_CONFIG. */
  outfit?: VtoOutfitFeatureConfig;
}

export const DISABLED_VTO_CONFIG: VtoFeatureConfig = Object.freeze({
  enabled: false,
  // Unconfigured, not 'mock'. A disabled config never reaches provider
  // resolution today, but naming the development provider on the fail-closed
  // constant is the kind of value that becomes load-bearing by accident.
  provider: '',
  supportedCategories: DEFAULT_VTO_SUPPORTED_CATEGORIES,
  mockLatencyMs: null,
  mockScenario: null,
  outfit: DISABLED_VTO_OUTFIT_CONFIG,
});

function normalizeCategories(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return DEFAULT_VTO_SUPPORTED_CATEGORIES;
  const cleaned = value
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim().toLowerCase());
  // An explicitly empty allowlist is a legitimate operator decision ("no
  // category is enabled right now"); only a malformed value falls back.
  return cleaned.length === value.length ? cleaned : DEFAULT_VTO_SUPPORTED_CATEGORIES;
}

export function normalizeVtoFeatureConfig(payload: unknown): VtoFeatureConfig {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return DISABLED_VTO_CONFIG;
  }
  const raw = payload as Record<string, unknown>;
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    return DISABLED_VTO_CONFIG;
  }
  // No default. An absent, blank or non-string provider is 'unconfigured',
  // which providers/index.ts resolves to `provider_unavailable` -- an operator
  // who enables VTO without naming a provider gets a visible 503, not a
  // silent mock generation.
  const provider = typeof raw.provider === 'string' && raw.provider.trim()
    ? raw.provider.trim()
    : '';
  const latency = typeof raw.mockLatencyMs === 'number' && Number.isFinite(raw.mockLatencyMs)
    ? Math.max(0, Math.min(60_000, Math.round(raw.mockLatencyMs)))
    : null;
  return {
    enabled: raw.enabled === true,
    ...(raw.integratedIntelligenceV1 === true ? { integratedIntelligenceV1: true } : {}),
    provider,
    supportedCategories: normalizeCategories(raw.supportedCategories),
    mockLatencyMs: latency,
    mockScenario: typeof raw.mockScenario === 'string' && raw.mockScenario.trim()
      ? raw.mockScenario.trim()
      : null,
    outfit: normalizeVtoOutfitConfig(raw.outfit),
  };
}

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export async function readVtoFeatureConfig(deps?: { rest?: Fetcher }): Promise<VtoFeatureConfig> {
  const read = deps?.rest ?? rest;
  try {
    const response = await read(
      `app_config?key=eq.${encodeURIComponent(VTO_CONFIG_KEY)}&select=value`,
      { method: 'GET' },
    );
    if (!response.ok) return DISABLED_VTO_CONFIG;
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length === 0) return DISABLED_VTO_CONFIG;
    return normalizeVtoFeatureConfig(rows[0]?.value);
  } catch {
    return DISABLED_VTO_CONFIG;
  }
}
