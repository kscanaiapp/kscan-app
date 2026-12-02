// B42 Visual Intelligence 2.0 / A1 — selective second-pass eligibility (SHADOW).
import assert from 'node:assert/strict';
import {
  evaluateSecondPassEligibility,
  formatSecondPassShadowLog,
  SECOND_PASS_MAX_ADDITIONAL_PASSES,
} from './secondPassEligibility.ts';
import { isSecondPassShadowEnabled, SECOND_PASS_SHADOW_DEFAULT_ENABLED } from './secondPassShadowConfig.ts';
import { projectScannerBrandIdentity } from './brandEvidence.ts';

const GARMENT = { item_type: 'sneakers', subtype: 'low-top', primary_color: 'white', confidence_score: 0.88 };
const graded = (over: Partial<{ exactItemHypothesis: string | null; exactMatchConfidence: 'low' | 'medium' | 'high' | null; distinctiveFeatures: string[] }> = {}) => ({
  exactItemHypothesis: null,
  exactMatchConfidence: null,
  distinctiveFeatures: [],
  ...over,
});
const evaluate = (identification: Record<string, unknown> | null, identity?: ReturnType<typeof graded> | null, requestMode = 'selected_item') =>
  evaluateSecondPassEligibility({ requestMode, identification, identity });

Deno.test('second pass: flag defaults OFF and parses the documented values', () => {
  assert.equal(SECOND_PASS_SHADOW_DEFAULT_ENABLED, false);
  assert.equal(isSecondPassShadowEnabled(() => undefined), false);
  for (const v of ['true', '1', 'on', 'YES']) assert.equal(isSecondPassShadowEnabled(() => v), true, v);
  for (const v of ['false', '0', 'off', 'no', 'maybe']) assert.equal(isSecondPassShadowEnabled(() => v), false, v);
});

Deno.test('second pass: a clear, well-identified garment is NOT eligible (no escalation by default)', () => {
  const d = evaluate({ ...GARMENT });
  assert.equal(d.eligible, false);
  assert.deepEqual(d.triggers, []);
  assert.equal(d.blocked, null);
  assert.equal(d.maxAdditionalPasses, SECOND_PASS_MAX_ADDITIONAL_PASSES);
  assert.equal(SECOND_PASS_MAX_ADDITIONAL_PASSES, 1);
});

Deno.test('second pass: never for multi-item detection, text, or commerce-only requests', () => {
  for (const mode of ['multi_item_detection', 'text', 'commerce_only']) {
    const d = evaluate({ ...GARMENT, logo_detected: true }, null, mode);
    assert.equal(d.eligible, false, mode);
    assert.equal(d.blocked, 'mode_ineligible', mode);
    assert.deepEqual(d.triggers, []);
  }
  assert.equal(evaluate({ ...GARMENT, logo_detected: true }, null, 'legacy_single_item').eligible, true);
});

Deno.test('second pass: non-fashion and missing identification are blocked', () => {
  assert.equal(evaluate(null).blocked, 'no_identification');
  assert.equal(evaluate({ item_type: 'NON_FASHION', non_fashion: true, logo_detected: true }).blocked, 'non_fashion');
  assert.equal(evaluate({ item_type: 'non_fashion', logo_detected: true }).blocked, 'non_fashion');
});

Deno.test('second pass: an image-quality problem asks for a re-shoot, not re-inference', () => {
  const d = evaluate({ item_type: 'unknown', confidence_score: 0.41, scan_quality_note: 'Move closer to the item.' });
  assert.equal(d.eligible, false);
  assert.equal(d.blocked, 'image_quality');
});

Deno.test('second pass: unknown garment type without a quality explanation is eligible', () => {
  const d = evaluate({ item_type: 'unknown', confidence_score: 0.71 });
  assert.equal(d.eligible, true);
  assert.deepEqual(d.triggers, ['garment_uncertain']);
});

Deno.test('second pass: wordmark vs confident logo conflict is eligible (raw and projected forms)', () => {
  const raw = { ...GARMENT, visible_brand_text: 'Nike', logo_detected: true, logo_brand: 'adidas', logo_confidence: 'high' };
  assert.deepEqual(evaluate(raw).triggers, ['brand_conflict']);
  // After the scanner's own projection the conflicting text is nulled; the
  // conflict must still be seen.
  const projected = projectScannerBrandIdentity(raw);
  assert.equal(projected.visible_brand_text, null);
  assert.deepEqual(evaluate(projected).triggers, ['brand_conflict']);
});

Deno.test('second pass: a visible but unattributed logo is eligible; an attributed one is not', () => {
  assert.deepEqual(evaluate({ ...GARMENT, logo_detected: true }).triggers, ['logo_unattributed']);
  assert.deepEqual(evaluate({ ...GARMENT, logo_detected: true, logo_brand: 'adidas', logo_confidence: 'high' }).triggers, []);
  assert.deepEqual(evaluate({ ...GARMENT, logo_detected: true, visible_brand_text: 'adidas' }).triggers, []);
});

Deno.test('second pass: verified brand with an unconfirmed model hypothesis is eligible only with graded identity', () => {
  const id = { ...GARMENT, visible_brand_text: 'adidas' };
  assert.deepEqual(evaluate(id, graded({ exactItemHypothesis: 'Stan Smith', exactMatchConfidence: 'medium' })).triggers, ['model_unconfirmed']);
  assert.deepEqual(evaluate(id, graded({ exactItemHypothesis: 'Stan Smith', exactMatchConfidence: 'high' })).triggers, []);
  assert.deepEqual(evaluate(id, graded({ distinctiveFeatures: ['perforated three stripes', 'green heel tab'] })).triggers, ['model_unidentified']);
  assert.deepEqual(evaluate(id, graded({ distinctiveFeatures: ['white upper'] })).triggers, []);
  // v124 identity layer off: model-level triggers are unknowable, never guessed.
  const absent = evaluate(id, null);
  assert.deepEqual(absent.triggers, []);
  assert.equal(absent.identityEvidence, 'absent');
  assert.equal(evaluate(id, graded()).identityEvidence, 'graded');
});

Deno.test('second pass: an UNVERIFIED brand hypothesis never triggers a model-level pass', () => {
  const d = evaluate({ ...GARMENT, brand_guess: 'adidas' }, graded({ exactItemHypothesis: 'Stan Smith', exactMatchConfidence: 'low' }));
  assert.deepEqual(d.triggers, []);
});

Deno.test('second pass: decision is deterministic and does not mutate its input', () => {
  const id = { ...GARMENT, logo_detected: true, distinctive_features: ['a', 'b'] };
  const snapshot = structuredClone(id);
  const a = evaluate(id, graded());
  const b = evaluate(id, graded());
  assert.deepEqual(a, b);
  assert.deepEqual(id, snapshot);
});

Deno.test('second pass: log line is closed codes only — no text, brand, model or identifiers', () => {
  const d = evaluate(
    { ...GARMENT, visible_brand_text: 'adidas', logo_detected: true, scan_quality_note: null },
    graded({ exactItemHypothesis: 'Stan Smith', exactMatchConfidence: 'low', distinctiveFeatures: ['green heel tab'] }),
  );
  const line = formatSecondPassShadowLog('selected_item', d);
  assert.match(
    line,
    /^\[scan-identify\] second_pass_shadow_v1 request_mode=selected_item eligible=[01] triggers=[a-z_,]+ blocked=[a-z_]+ identity_evidence=(graded|absent) max_additional_passes=1$/,
  );
  assert.doesNotMatch(line, /adidas|stan|smith|heel|sneaker|https?:/i);
  assert.match(formatSecondPassShadowLog('../../etc', d), /request_mode=other /);
});

// ── Wiring (index.ts is a server module; pin the call site by source) ───────

const INDEX = Deno.readTextFileSync(new URL('./index.ts', import.meta.url));
const MODULE = Deno.readTextFileSync(new URL('./secondPassEligibility.ts', import.meta.url));

Deno.test('WIRING: exactly one evaluation call site, gated on the shadow flag, log-only', () => {
  assert.equal((INDEX.match(/evaluateSecondPassEligibility\(/g) ?? []).length, 1);
  assert.equal((INDEX.match(/isSecondPassShadowEnabled\(\)/g) ?? []).length, 1);
  const start = INDEX.indexOf('if (isSecondPassShadowEnabled()) {');
  assert.ok(start > 0);
  const block = INDEX.slice(start, INDEX.indexOf('\n    }\n', start) + 6);
  assert.match(block, /console\.log\(formatSecondPassShadowLog\(requestModeForRoute, evaluateSecondPassEligibility\(/);
  // Nothing in the block can call a model, a provider, or touch the response.
  assert.doesNotMatch(block, /callGemini|fetch\(|await |completedResponse\s*=|finalRecommendedProducts\s*=|return /);
});

Deno.test('WIRING: evaluated after final normalization, on the projected identification', () => {
  const normalizedAt = INDEX.indexOf('const completedNormalizedId = normalizeIdentification(');
  const projectedAt = INDEX.indexOf('identification = projectScannerBrandIdentity(identification)');
  const shadowAt = INDEX.indexOf('if (isSecondPassShadowEnabled()) {');
  assert.ok(projectedAt > 0 && normalizedAt > projectedAt && shadowAt > normalizedAt);
  assert.match(INDEX.slice(shadowAt, shadowAt + 600), /identity: intelligenceGate\?\.commerceIdentity \?\? null/);
});

Deno.test('WIRING: the eligibility module cannot reach the network, env or storage', () => {
  assert.doesNotMatch(MODULE, /fetch\(|Deno\.env|Deno\.(read|write)|console\.|supabase|callGemini|generativelanguage/);
  const imports = [...MODULE.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./brandEvidence.ts']);
});
