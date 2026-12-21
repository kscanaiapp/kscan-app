/**
 * Scanner Contextual Intelligence V2 control (Build 42 product-depth lane).
 *
 * disabled -> exact pre-V2 behaviour: no `scannerContextualIntelligence` block
 *             on any response, `refinement` on a commerce_only request is
 *             ignored exactly as any other unknown body field was, and no
 *             `scanner_contextual_v2` log line is written.
 * enabled  -> completed Scanner/TextScan responses carry one additive,
 *             metadata-only `scannerContextualIntelligence` block, and an
 *             authenticated commerce_only request may carry a signed
 *             `refinement` that reuses the original scan context instead of
 *             repeating visual recognition.
 *
 * Default OFF and FAIL CLOSED: only an explicit true value enables it. A
 * malformed value ("ture", "1 ", "enabled", "") is OFF, so a typo can never
 * activate new response fields or a new request shape.
 *
 * Rollback without redeploy: unset SCANNER_CONTEXTUAL_INTELLIGENCE_V2_ENABLED
 * (or set it to anything that is not exactly true/1/on/yes).
 */

export const SCANNER_CONTEXTUAL_INTELLIGENCE_V2_VERSION = 1 as const;
export const SCANNER_CONTEXTUAL_INTELLIGENCE_V2_CONTRACT = 'scanner_contextual_intelligence_v2' as const;
export const SCANNER_CONTEXTUAL_INTELLIGENCE_V2_ENV = 'SCANNER_CONTEXTUAL_INTELLIGENCE_V2_ENABLED' as const;
export const SCANNER_CONTEXTUAL_INTELLIGENCE_V2_DEFAULT_ENABLED = false;

const TRUE_VALUES = new Set(['true', '1', 'on', 'yes']);

export function isScannerContextualIntelligenceV2Enabled(
  envGet: (key: string) => string | undefined = (key) => {
    try {
      return Deno.env.get(key);
    } catch {
      return undefined;
    }
  },
): boolean {
  let raw: string | undefined;
  try {
    raw = envGet(SCANNER_CONTEXTUAL_INTELLIGENCE_V2_ENV);
  } catch {
    return SCANNER_CONTEXTUAL_INTELLIGENCE_V2_DEFAULT_ENABLED;
  }
  if (typeof raw !== 'string') return SCANNER_CONTEXTUAL_INTELLIGENCE_V2_DEFAULT_ENABLED;
  return TRUE_VALUES.has(raw.trim().toLowerCase());
}

/**
 * Every bound the V2 layer introduces. None of these widens an existing limit:
 * provider fan-out, result counts, image size, detection count, quota and
 * timeouts all stay where index.ts and scanCommerceRouter.ts already put them.
 */
export const V2_LIMITS = Object.freeze({
  /** Attribute observations emitted for one garment. */
  maxAttributes: 40,
  /** Free-text distinctive details kept (after sanitization). */
  maxDistinctiveDetails: 6,
  /** Max characters of any free-text value kept from model output. */
  maxFreeTextLength: 48,
  /** Outfit components described (sanitizeDetectedGarments already bounds input). */
  maxOutfitComponents: 8,
  maxOutfitRelationships: 16,
  /** Products explained; the commerce shelf is already capped at 10. */
  maxExplainedProducts: 10,
  /** Changes one refinement request may carry. */
  maxRefinementChanges: 4,
  /** Free-text refinement phrase length (parsed deterministically, never sent to a model). */
  maxRefinementTextLength: 160,
  /** Serialized refinement context token. */
  maxContextTokenBytes: 4096,
  /** A scan context may be refined for this long, then a new scan is required. */
  contextTokenTtlMs: 30 * 60 * 1000,
  /** Tolerated clock skew for a token issued "in the future". */
  contextTokenClockSkewMs: 60 * 1000,
  /** Whole V2 block; if exceeded the block is omitted rather than truncated. */
  maxContractBytes: 24 * 1024,
});
