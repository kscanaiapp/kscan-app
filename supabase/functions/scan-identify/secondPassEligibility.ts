/**
 * Scanner selective second pass — deterministic eligibility (Build 42, VI 2.0 / A1).
 *
 * Answers ONE question from evidence the pipeline already produced: would a
 * single additional inference pass on the SAME (already PII-masked) image be
 * justified for this scan? It never makes that call.
 *
 * Why identification-only. In the deferred multi-item flow the image-bearing
 * request (`selected_item`) completes BEFORE commerce runs, and the request
 * that sees the offers (`commerce_only`) carries no image. A shelf-informed
 * second image pass would therefore require retaining customer images
 * server-side between requests, which the edge-first privacy boundary rules
 * out. Eligibility is decided where the image is, from identification evidence.
 *
 * Bounded by construction:
 *   - at most ONE additional pass per eligible request (`maxAdditionalPasses`);
 *   - never for multi-item detection, text scans, non-fashion, or scans whose
 *     problem is image quality (a re-shoot is the remedy, not re-inference);
 *   - the decision is closed codes only -- no text, brand, title or id.
 */

import { resolveScannerBrandEvidence } from './brandEvidence.ts';

export const SECOND_PASS_SHADOW_VERSION = 1 as const;
export const SECOND_PASS_MAX_ADDITIONAL_PASSES = 1 as const;

/** Below this the model is unsure what the garment IS. Mirrors the prompt's 0.60 rescan band. */
export const SECOND_PASS_GARMENT_CONFIDENCE_FLOOR = 0.6;

export type SecondPassTrigger =
  /** Wordmark and a confident logo name different brands; brand left unconfirmed. */
  | 'brand_conflict'
  /** A logo is visible but no brand could be attributed to it. */
  | 'logo_unattributed'
  /** Brand verified; a product-model hypothesis exists but is not high-confidence. */
  | 'model_unconfirmed'
  /** Brand verified with distinctive details, but no product-model hypothesis at all. */
  | 'model_unidentified'
  /** The garment type itself is unknown, with no image-quality explanation. */
  | 'garment_uncertain';

export type SecondPassBlock =
  | 'mode_ineligible'
  | 'no_identification'
  | 'non_fashion'
  | 'image_quality';

export type SecondPassDecision = {
  version: typeof SECOND_PASS_SHADOW_VERSION;
  eligible: boolean;
  triggers: SecondPassTrigger[];
  blocked: SecondPassBlock | null;
  /** graded: v124 commerce identity evidence was available; absent: model triggers unknowable. */
  identityEvidence: 'graded' | 'absent';
  maxAdditionalPasses: typeof SECOND_PASS_MAX_ADDITIONAL_PASSES;
};

export type SecondPassIdentityEvidence = {
  exactItemHypothesis: string | null;
  exactMatchConfidence: 'low' | 'medium' | 'high' | null;
  distinctiveFeatures: string[];
} | null | undefined;

const ELIGIBLE_MODES = new Set(['selected_item', 'legacy_single_item']);

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function isUnknownType(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const v = value.trim().toLowerCase();
  return v === '' || v === 'unknown' || v === 'other' || v === 'unclear';
}

/**
 * @param identification the scanner-projected identification (brand fields
 *        already made safe by projectScannerBrandIdentity when enabled).
 * @param identity       v124 graded commerce identity, when that layer ran.
 */
export function evaluateSecondPassEligibility(input: {
  requestMode: string;
  identification: Record<string, unknown> | null | undefined;
  identity?: SecondPassIdentityEvidence;
}): SecondPassDecision {
  const identityEvidence = input.identity ? 'graded' : 'absent';
  const decide = (blocked: SecondPassBlock | null, triggers: SecondPassTrigger[]): SecondPassDecision => ({
    version: SECOND_PASS_SHADOW_VERSION,
    eligible: blocked === null && triggers.length > 0,
    triggers: blocked === null ? triggers : [],
    blocked,
    identityEvidence,
    maxAdditionalPasses: SECOND_PASS_MAX_ADDITIONAL_PASSES,
  });

  if (!ELIGIBLE_MODES.has(input.requestMode)) return decide('mode_ineligible', []);
  const id = input.identification;
  if (!id || typeof id !== 'object') return decide('no_identification', []);
  if (id.non_fashion === true || String(id.item_type ?? '').trim().toUpperCase() === 'NON_FASHION') {
    return decide('non_fashion', []);
  }

  const confidence = typeof id.confidence_score === 'number' && Number.isFinite(id.confidence_score)
    ? id.confidence_score
    : null;
  const lowConfidence = confidence !== null && confidence < SECOND_PASS_GARMENT_CONFIDENCE_FLOOR;
  // The model told the customer how to improve the photo: re-inference on the
  // same pixels is not the remedy.
  if (lowConfidence && nonEmpty(id.scan_quality_note)) return decide('image_quality', []);

  const triggers: SecondPassTrigger[] = [];
  const brand = resolveScannerBrandEvidence(id);
  const projectedConflict =
    typeof id.brand_evidence === 'object' && id.brand_evidence !== null &&
    (id.brand_evidence as Record<string, unknown>).conflict === true;

  if (brand.conflict === true || projectedConflict) {
    triggers.push('brand_conflict');
  } else if (id.logo_detected === true && !brand.verified) {
    triggers.push('logo_unattributed');
  }

  if (brand.verified && input.identity) {
    const hypothesis = input.identity.exactItemHypothesis;
    if (nonEmpty(hypothesis)) {
      if (input.identity.exactMatchConfidence !== 'high') triggers.push('model_unconfirmed');
    } else if ((input.identity.distinctiveFeatures ?? []).filter(nonEmpty).length >= 2) {
      triggers.push('model_unidentified');
    }
  }

  if (isUnknownType(id.item_type) || lowConfidence) triggers.push('garment_uncertain');

  return decide(null, triggers);
}

/** Closed codes only. Safe to log: no text, brand, title, URL or identifier. */
export function formatSecondPassShadowLog(requestMode: string, d: SecondPassDecision): string {
  const mode = ELIGIBLE_MODES.has(requestMode) || requestMode === 'multi_item_detection' || requestMode === 'commerce_only'
    ? requestMode
    : 'other';
  return `[scan-identify] second_pass_shadow_v1 request_mode=${mode} eligible=${d.eligible ? 1 : 0} ` +
    `triggers=${d.triggers.join(',') || 'none'} blocked=${d.blocked ?? 'none'} ` +
    `identity_evidence=${d.identityEvidence} max_additional_passes=${d.maxAdditionalPasses}`;
}
